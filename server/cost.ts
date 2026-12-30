// Adapted from server/cost.ts of paseo-plugin-devin (MIT, Copyright (c) 2026 edynasty), commit 506c793. See THIRD_PARTY_NOTICES.md.
import type { ProviderMetric } from "@getpaseo/plugin/server/provider";
import {
  extractEffortSuffix,
  parseFusionNativeModelId,
  stripSpeedSuffix,
  type DevinCliModelsOutput,
} from "./models.ts";

export interface ModelTokenPricing {
  readonly inputUsdPerMillion: number;
  readonly cachedInputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly isFree: boolean;
}

export interface ModelPricingIndex {
  readonly byUid: ReadonlyMap<string, ModelTokenPricing>;
  readonly byRootSpeed: ReadonlyMap<string, ModelTokenPricing>;
  readonly labelByUid: ReadonlyMap<string, string>;
  readonly labelByRoot: ReadonlyMap<string, string>;
}

export interface TokenUsageCounts {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly outputTokens: number;
}

export interface ModelCostBreakdown extends TokenUsageCounts {
  readonly modelKey: string;
  readonly label: string;
  readonly messageCount: number;
  readonly costUsd: number;
  readonly isFree: boolean;
  readonly priced: boolean;
}

export interface SessionCostSnapshot extends TokenUsageCounts {
  readonly totalCostUsd: number;
  readonly messageCount: number;
  readonly allFree: boolean;
  readonly hasKnownPricing: boolean;
  readonly byModel: readonly ModelCostBreakdown[];
}

export interface DevinMessageUsageRow {
  readonly id: string;
  readonly modelUid: string;
  readonly inputTokens: number;
  readonly cacheCreationTokens: number;
  readonly cacheReadTokens: number;
  readonly outputTokens: number;
}

export function roundUsd(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 1_000_000) / 1_000_000;
}

function toNonNegativeNumber(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function normalizeModelRoot(modelUid: string): { root: string; speed: "standard" | "fast" | "ultrafast" } {
  const { base: withoutSpeed, speed } = stripSpeedSuffix(modelUid);
  let cursor = withoutSpeed;
  if (cursor.endsWith("-1m")) cursor = cursor.slice(0, -"-1m".length);
  if (cursor.endsWith("-thinking")) cursor = cursor.slice(0, -"-thinking".length);
  const { root } = extractEffortSuffix(cursor);
  return { root, speed };
}

function humanizeModelRoot(root: string): string {
  return root
    .split("-")
    .filter(Boolean)
    .map((part) => {
      if (part === "gpt") return "GPT";
      if (part === "swe") return "SWE";
      if (part === "glm") return "GLM";
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ")
    .replace(/\b(GPT|SWE|GLM) (\d+) (\d+)\b/g, "$1-$2.$3")
    .replace(/\b(Claude [A-Za-z]+) (\d+) (\d+)\b/g, "$1 $2.$3");
}

function parseRateSegment(segment: string): ModelTokenPricing | null {
  const trimmed = segment.trim();
  if (!trimmed) return null;
  if (/^free$/i.test(trimmed)) {
    return {
      inputUsdPerMillion: 0,
      cachedInputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      isFree: true,
    };
  }

  let inputUsdPerMillion: number | undefined;
  let cachedInputUsdPerMillion: number | undefined;
  let outputUsdPerMillion: number | undefined;

  for (const part of trimmed.split("·")) {
    const item = part.trim();
    const match = /^\$([\d.]+)\s*\/\s*1M\s+(.+)$/i.exec(item);
    if (!match) continue;
    const rate = Number(match[1]);
    if (!Number.isFinite(rate) || rate < 0) continue;
    const label = match[2].trim().toLowerCase();
    if (label.includes("cached")) {
      cachedInputUsdPerMillion = rate;
    } else if (label.includes("output")) {
      outputUsdPerMillion = rate;
    } else if (label.includes("input")) {
      inputUsdPerMillion = rate;
    }
  }

  if (
    inputUsdPerMillion === undefined &&
    cachedInputUsdPerMillion === undefined &&
    outputUsdPerMillion === undefined
  ) {
    return null;
  }

  const input = inputUsdPerMillion ?? 0;
  const cached = cachedInputUsdPerMillion ?? input;
  const output = outputUsdPerMillion ?? 0;
  return {
    inputUsdPerMillion: input,
    cachedInputUsdPerMillion: cached,
    outputUsdPerMillion: output,
    isFree: input === 0 && cached === 0 && output === 0,
  };
}

/**
 * Extracts primary (non-Sidekick) USD/1M pricing from a Devin CLI variant's `cost_summary` / `cost_tier`.
 */
export function parsePrimaryPricingFromSummary(
  costSummary?: string,
  costTier?: string,
): ModelTokenPricing | null {
  if (costSummary) {
    const sidekickColon = /·\s*Sidekick:\s*/i.exec(costSummary);
    const primarySegment = sidekickColon
      ? costSummary.slice(0, sidekickColon.index)
      : costSummary
          .split("·")
          .filter((part) => !/\bsidekick\b/i.test(part))
          .join(" · ");
    const parsed = parseRateSegment(primarySegment);
    if (parsed) return parsed;
  }
  if (costTier?.trim().toLowerCase() === "free") {
    return {
      inputUsdPerMillion: 0,
      cachedInputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      isFree: true,
    };
  }
  return null;
}

export function buildPricingIndex(cliModels: DevinCliModelsOutput | null): ModelPricingIndex {
  const byUid = new Map<string, ModelTokenPricing>();
  const byRootSpeed = new Map<string, ModelTokenPricing>();
  const labelByUid = new Map<string, string>();
  const labelByRoot = new Map<string, string>();

  if (!cliModels) {
    return { byUid, byRootSpeed, labelByUid, labelByRoot };
  }

  for (const family of cliModels.families) {
    const isFusionFamily = family.family_uid === "fusion";
    if (!isFusionFamily) {
      const normalizedFamilyUid = family.family_uid.toLowerCase().replace(/\./g, "-");
      labelByRoot.set(normalizedFamilyUid, family.family_label);
    }

    for (const variant of family.variants) {
      if (!isFusionFamily) {
        labelByUid.set(variant.model_uid, family.family_label);
      }
      const pricing = parsePrimaryPricingFromSummary(variant.cost_summary, variant.cost_tier);
      if (pricing) {
        byUid.set(variant.model_uid, pricing);
      }

      if (!isFusionFamily) {
        const { root, speed } = normalizeModelRoot(variant.model_uid);
        if (!labelByRoot.has(root)) {
          labelByRoot.set(root, family.family_label);
        }
        if (pricing) {
          const key = `${root}|${speed}`;
          if (!byRootSpeed.has(key)) {
            byRootSpeed.set(key, pricing);
          }
        }
      }
    }
  }

  return { byUid, byRootSpeed, labelByUid, labelByRoot };
}

/** Devin's own helper calls (history compaction and summaries), not a model the user chose. */
const isInternalModel = (uid: string) => /^(compactor|summarizer)$/i.test(uid.trim());

export function resolveModelPricing(
  index: ModelPricingIndex,
  modelUid: string,
  preferredSpeed?: string,
): ModelTokenPricing | null {
  const uid = modelUid.trim();
  if (!uid || isInternalModel(uid)) return null;

  const normalizedSpeed =
    preferredSpeed === "fast" || preferredSpeed === "ultrafast" ? preferredSpeed : "standard";

  if (uid.startsWith("fusion-")) {
    const exact = index.byUid.get(uid);
    if (exact && normalizedSpeed === "standard") return exact;
    const parsed = parseFusionNativeModelId(uid);
    if (parsed) {
      const leadPriced =
        index.byRootSpeed.get(`${parsed.leadId}|${normalizedSpeed}`) ??
        index.byRootSpeed.get(`${parsed.leadId}|standard`);
      if (leadPriced) return leadPriced;
    }
    return exact ?? null;
  }

  const { root, speed: uidSpeed } = normalizeModelRoot(uid);
  if (uidSpeed === "standard" && normalizedSpeed !== "standard") {
    const speedMatch = index.byRootSpeed.get(`${root}|${normalizedSpeed}`);
    if (speedMatch) return speedMatch;
  }

  const exact = index.byUid.get(uid);
  if (exact) return exact;

  return (
    index.byRootSpeed.get(`${root}|${uidSpeed}`) ??
    index.byRootSpeed.get(`${root}|standard`) ??
    null
  );
}

export function resolveModelDisplayGroup(
  index: ModelPricingIndex,
  modelUid: string,
): { key: string; label: string } {
  const uid = modelUid.trim();
  if (!uid) return { key: "unknown", label: "Unknown" };
  if (isInternalModel(uid)) {
    return { key: uid.toLowerCase(), label: uid.toLowerCase() === "compactor" ? "Compactor" : "Summarizer" };
  }
  if (uid.startsWith("fusion-")) {
    const parsed = parseFusionNativeModelId(uid);
    if (parsed) {
      const leadLabel = index.labelByRoot.get(parsed.leadId) ?? humanizeModelRoot(parsed.leadId);
      return { key: parsed.leadId, label: leadLabel };
    }
  }
  const { root } = normalizeModelRoot(uid);
  const label = index.labelByUid.get(uid) ?? index.labelByRoot.get(root) ?? humanizeModelRoot(root);
  return { key: root, label };
}

export function computeTokensCostUsd(
  tokens: TokenUsageCounts,
  pricing: ModelTokenPricing,
): number {
  if (pricing.isFree) return 0;
  const usd =
    (tokens.inputTokens * pricing.inputUsdPerMillion +
      tokens.cachedInputTokens * pricing.cachedInputUsdPerMillion +
      tokens.outputTokens * pricing.outputUsdPerMillion) /
    1_000_000;
  return roundUsd(usd);
}

export function aggregateSessionCostFromMessages(
  rows: readonly DevinMessageUsageRow[],
  pricingIndex: ModelPricingIndex,
): SessionCostSnapshot {
  let totalCostUsd = 0;
  let totalInput = 0;
  let totalCached = 0;
  let totalOutput = 0;
  let totalMessages = 0;
  let hasKnownPricing = false;
  let allPricedAreFree = true;

  const groups = new Map<
    string,
    {
      label: string;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
      messageCount: number;
      costUsd: number;
      isFree: boolean;
      priced: boolean;
    }
  >();

  for (const row of rows) {
    const inputTokens = toNonNegativeNumber(row.inputTokens) + toNonNegativeNumber(row.cacheCreationTokens);
    const cachedInputTokens = toNonNegativeNumber(row.cacheReadTokens);
    const outputTokens = toNonNegativeNumber(row.outputTokens);
    if (inputTokens === 0 && cachedInputTokens === 0 && outputTokens === 0) continue;

    const pricing = resolveModelPricing(pricingIndex, row.modelUid);
    const rowCost = pricing
      ? computeTokensCostUsd({ inputTokens, cachedInputTokens, outputTokens }, pricing)
      : 0;

    if (pricing) {
      hasKnownPricing = true;
      if (!pricing.isFree) allPricedAreFree = false;
    }

    totalCostUsd += rowCost;
    totalInput += inputTokens;
    totalCached += cachedInputTokens;
    totalOutput += outputTokens;
    totalMessages += 1;

    const groupInfo = resolveModelDisplayGroup(pricingIndex, row.modelUid);
    let bucket = groups.get(groupInfo.key);
    if (!bucket) {
      bucket = {
        label: groupInfo.label,
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        messageCount: 0,
        costUsd: 0,
        isFree: pricing?.isFree ?? false,
        priced: pricing !== null,
      };
      groups.set(groupInfo.key, bucket);
    }
    bucket.inputTokens += inputTokens;
    bucket.cachedInputTokens += cachedInputTokens;
    bucket.outputTokens += outputTokens;
    bucket.messageCount += 1;
    bucket.costUsd = roundUsd(bucket.costUsd + rowCost);
    if (pricing) {
      bucket.priced = true;
      if (!pricing.isFree) bucket.isFree = false;
    }
  }

  const byModel: ModelCostBreakdown[] = [...groups.entries()]
    .map(([modelKey, item]) => ({
      modelKey,
      ...item,
    }))
    .sort((a, b) => {
      if (b.costUsd !== a.costUsd) return b.costUsd - a.costUsd;
      const bTokens = b.inputTokens + b.cachedInputTokens + b.outputTokens;
      const aTokens = a.inputTokens + a.cachedInputTokens + a.outputTokens;
      return bTokens - aTokens;
    });

  return {
    totalCostUsd: roundUsd(totalCostUsd),
    inputTokens: totalInput,
    cachedInputTokens: totalCached,
    outputTokens: totalOutput,
    messageCount: totalMessages,
    allFree: hasKnownPricing && allPricedAreFree && roundUsd(totalCostUsd) === 0,
    hasKnownPricing,
    byModel,
  };
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.0001) return "<$0.0001";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3).replace(/0$/, "")}`;
  return `$${amount.toFixed(2)}`;
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m >= 100 ? Math.round(m) : Number(m.toFixed(1))}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : Number(k.toFixed(1))}K`;
  }
  return `${Math.round(tokens)}`;
}

export function formatTokenSummary(tokens: TokenUsageCounts): string {
  const parts: string[] = [];
  if (tokens.inputTokens > 0) parts.push(`${formatCompactTokens(tokens.inputTokens)} 入力`);
  if (tokens.cachedInputTokens > 0) {
    parts.push(`${formatCompactTokens(tokens.cachedInputTokens)} キャッシュ`);
  }
  if (tokens.outputTokens > 0) parts.push(`${formatCompactTokens(tokens.outputTokens)} 出力`);
  return parts.length > 0 ? parts.join(" · ") : "0";
}

export function buildSessionMetrics(snapshot: SessionCostSnapshot): ProviderMetric[] {
  const metrics: ProviderMetric[] = [];
  if (snapshot.hasKnownPricing) {
    metrics.push({
      label: "費用(概算)",
      value: snapshot.allFree ? "無料" : formatUsd(snapshot.totalCostUsd),
      ...(snapshot.allFree ? { tone: "ok" as const } : {}),
    });
  }

  const totalTokens = snapshot.inputTokens + snapshot.cachedInputTokens + snapshot.outputTokens;
  if (totalTokens > 0) {
    metrics.push({
      label: "トークン",
      value: formatTokenSummary(snapshot),
    });
  }

  const visibleModels = snapshot.byModel.filter((m) => !isInternalModel(m.modelKey));
  if (visibleModels.length > 1) {
    for (const model of visibleModels.slice(0, 3)) {
      const modelTokens = model.inputTokens + model.cachedInputTokens + model.outputTokens;
      const value = model.isFree
        ? `無料 · ${formatCompactTokens(modelTokens)}`
        : model.priced
          ? formatUsd(model.costUsd)
          : formatCompactTokens(modelTokens);
      metrics.push({
        label: model.label,
        value,
        ...(model.isFree ? { tone: "ok" as const } : {}),
      });
    }
  }

  return metrics;
}

export function buildTurnMetrics(delta: SessionCostSnapshot | null): ProviderMetric[] | undefined {
  if (!delta) return undefined;
  const metrics: ProviderMetric[] = [];
  if (delta.hasKnownPricing) {
    metrics.push({
      label: "費用(概算)",
      value: delta.allFree ? "無料" : formatUsd(delta.totalCostUsd),
      ...(delta.allFree ? { tone: "ok" as const } : {}),
    });
  }
  const totalTokens = delta.inputTokens + delta.cachedInputTokens + delta.outputTokens;
  if (totalTokens > 0) {
    metrics.push({
      label: "トークン",
      value: formatTokenSummary(delta),
    });
  }
  return metrics.length > 0 ? metrics : undefined;
}
