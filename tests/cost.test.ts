// Adapted from server/cost.test.ts of paseo-plugin-devin (MIT, Copyright (c) 2026 edynasty), commit 506c793. See THIRD_PARTY_NOTICES.md.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  aggregateSessionCostFromMessages,
  buildPricingIndex,
  buildSessionMetrics,
  buildTurnMetrics,
  formatUsd,
  parsePrimaryPricingFromSummary,
  resolveModelPricing,
} from "../server/cost.ts";
import type { DevinCliModelsOutput } from "../server/models.ts";

const SAMPLE_CLI_MODELS: DevinCliModelsOutput = {
  families: [
    {
      family_uid: "swe-2-1",
      family_label: "SWE-2.1",
      variants: [
        { model_uid: "swe-2-1-medium", label: "SWE-2.1 Medium", cost_tier: "Free" },
        {
          model_uid: "swe-2-1-medium-lightning",
          label: "SWE-2.1 Ultrafast Medium",
          cost_tier: "High cost",
          cost_summary: "$5 / 1M Input · $0.5 / 1M Cached input · $25 / 1M Output",
        },
      ],
    },
    {
      family_uid: "claude-opus-5-5",
      family_label: "Claude Opus 5.5",
      variants: [
        {
          model_uid: "claude-opus-5-5-medium",
          label: "Claude Opus 5.5 Medium",
          cost_tier: "High cost",
          cost_summary: "$4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output",
        },
        {
          model_uid: "claude-opus-5-5-high-fast",
          label: "Claude Opus 5.5 High Fast",
          cost_tier: "High cost",
          cost_summary: "$8 / 1M Input · $0.4 / 1M Cached input · $40 / 1M Output",
        },
      ],
    },
    {
      family_uid: "fusion",
      family_label: "Fusion",
      variants: [
        {
          model_uid: "fusion-claude-opus-5-5-high-sidekick-swe-2-1-medium",
          label: "Fusion (Claude Opus 5.5 High + SWE-2.1 Medium)",
          cost_tier: "High cost",
          cost_summary:
            "$4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output · Sidekick: Free",
        },
      ],
    },
  ],
};

describe("cost pricing & aggregation", () => {
  it("parses paid, free, and fusion primary pricing summaries", () => {
    assert.deepEqual(
      parsePrimaryPricingFromSummary(
        "$4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output · Sidekick: Free",
        "High cost",
      ),
      {
        inputUsdPerMillion: 4,
        cachedInputUsdPerMillion: 0.2,
        outputUsdPerMillion: 20,
        isFree: false,
      },
    );

    assert.deepEqual(parsePrimaryPricingFromSummary(undefined, "Free"), {
      inputUsdPerMillion: 0,
      cachedInputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      isFree: true,
    });
  });

  it("resolves variant pricing across effort levels and speed modes", () => {
    const index = buildPricingIndex(SAMPLE_CLI_MODELS);

    const opusMax = resolveModelPricing(index, "claude-opus-5-5-max");
    assert.equal(opusMax?.inputUsdPerMillion, 4);
    assert.equal(opusMax?.outputUsdPerMillion, 20);

    const opusFast = resolveModelPricing(index, "claude-opus-5-5-medium", "fast");
    assert.equal(opusFast?.inputUsdPerMillion, 8);
    assert.equal(opusFast?.outputUsdPerMillion, 40);

    const sweFree = resolveModelPricing(index, "swe-2-1-high");
    assert.equal(sweFree?.isFree, true);

    const sweUltrafast = resolveModelPricing(index, "swe-2-1-high", "ultrafast");
    assert.equal(sweUltrafast?.inputUsdPerMillion, 5);

    assert.equal(resolveModelPricing(index, "compactor"), null);
  });

  it("aggregates mixed Fusion Lead + Sidekick usage and builds clean session/turn metrics", () => {
    const index = buildPricingIndex(SAMPLE_CLI_MODELS);

    const before = aggregateSessionCostFromMessages(
      [
        {
          id: "m1",
          modelUid: "claude-opus-5-5-max",
          inputTokens: 50_000,
          cacheCreationTokens: 50_000, // 100K input => $0.40
          cacheReadTokens: 1_000_000, // 1M cached => $0.20
          outputTokens: 10_000, // 10K out => $0.20
        },
      ],
      index,
    );
    assert.equal(before.totalCostUsd, 0.8);
    assert.equal(before.allFree, false);

    const after = aggregateSessionCostFromMessages(
      [
        {
          id: "m1",
          modelUid: "claude-opus-5-5-max",
          inputTokens: 50_000,
          cacheCreationTokens: 50_000,
          cacheReadTokens: 1_000_000,
          outputTokens: 10_000,
        },
        {
          id: "m2",
          modelUid: "swe-2-1-medium",
          inputTokens: 20_000,
          cacheCreationTokens: 0,
          cacheReadTokens: 80_000,
          outputTokens: 5_000,
        },
        {
          id: "m3",
          modelUid: "claude-opus-5-5-high",
          inputTokens: 25_000,
          cacheCreationTokens: 0, // 25K input => $0.10
          cacheReadTokens: 0,
          outputTokens: 5_000, // 5K out => $0.10
        },
      ],
      index,
    );

    assert.equal(after.totalCostUsd, 1);
    assert.equal(after.byModel.length, 2);
    assert.equal(after.byModel[0].label, "Claude Opus 5.5");
    assert.equal(after.byModel[0].costUsd, 1);
    assert.equal(after.byModel[1].label, "SWE-2.1");
    assert.equal(after.byModel[1].isFree, true);

    const sessionMetrics = buildSessionMetrics(after);
    assert.equal(sessionMetrics[0].label, "費用(概算)");
    assert.equal(sessionMetrics[0].value, "$1.00");
    assert.equal(sessionMetrics[1].label, "トークン");
    assert.ok(sessionMetrics.some((m) => m.label === "Claude Opus 5.5" && m.value === "$1.00"));
    assert.ok(sessionMetrics.some((m) => m.label === "SWE-2.1" && m.value.startsWith("無料")));

    const turnMetrics = buildTurnMetrics(before);
    assert.ok(turnMetrics);
    assert.equal(turnMetrics[0]!.label, "費用(概算)");
    assert.equal(turnMetrics[0]!.value, "$0.80");
  });

  it("formats USD values clearly across micro and standard magnitudes", () => {
    assert.equal(formatUsd(0), "$0.00");
    assert.equal(formatUsd(0.00002), "<$0.0001");
    assert.equal(formatUsd(0.0042), "$0.0042");
    assert.equal(formatUsd(0.25), "$0.25");
    assert.equal(formatUsd(1.425), "$1.43");
  });
});
