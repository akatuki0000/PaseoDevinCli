// Adapted from server/provider.ts of paseo-plugin-devin (MIT, Copyright (c) 2026 edynasty), commit 506c793. See THIRD_PARTY_NOTICES.md.
// Shows Devin's many Fusion models as one "fusion" model with a lead, a sidekick, an effort level and a speed.
import type { AcpConfigureContext, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderConfigState, ProviderSetting } from "@getpaseo/plugin/server/provider";
import {
  FUSION_MODEL_ID,
  OPTION_FUSION_LEAD,
  OPTION_FUSION_SIDEKICK,
  OPTION_SPEED,
} from "../shared/catalog.ts";
import type { Catalog } from "./catalog.ts";
import { parseFusionNativeModelId, resolveFusionPairing } from "./models.ts";

interface SessionRuntimeState {
  leadId?: string;
  sidekickId?: string;
  desiredThinking?: string;
  desiredSpeed?: string;
}

export function createDevinTransformer(
  catalogSource: Catalog,
): AcpTransformer & { forget(sessionId: string): void } {
  const sessions = new Map<string, SessionRuntimeState>();

  function sessionStateFor(sessionId: string): SessionRuntimeState {
    let state = sessions.get(sessionId);
    if (!state) {
      state = {};
      sessions.set(sessionId, state);
    }
    return state;
  }

  async function applyFusionPairing(
    context: AcpConfigureContext,
    state: SessionRuntimeState,
    targetAcpModelId: string,
    opts: { preserveThinking: boolean; preserveSpeed: boolean },
  ): Promise<void> {
    const beforeValues = await context.config.read();
    const prevThinking =
      state.desiredThinking ??
      (typeof beforeValues.thought_level === "string" ? beforeValues.thought_level : undefined);
    const prevSpeed =
      state.desiredSpeed ??
      (typeof beforeValues.speed === "string" ? beforeValues.speed : undefined);

    if (beforeValues.model !== targetAcpModelId) {
      await context.config.set("model", targetAcpModelId);
    }

    const afterCatalog = context.catalog();
    const afterValues = await context.config.read();

    if (
      opts.preserveThinking &&
      prevThinking &&
      afterCatalog.thinkingOptions?.some((option) => option.id === prevThinking) &&
      afterValues.thought_level !== prevThinking
    ) {
      await context.config.set("thought_level", prevThinking);
    }

    if (
      opts.preserveSpeed &&
      prevSpeed &&
      "speed" in afterValues &&
      afterValues.speed !== prevSpeed
    ) {
      try {
        await context.config.set("speed", prevSpeed);
      } catch {
        // Selected pairing may not support the previous speed (e.g. Fast unavailable on this sidekick).
      }
    }
  }

  return {
    forget: (sessionId) => {
      sessions.delete(sessionId);
    },

    async discover(catalog) {
      if (catalog.models.length === 0) return catalog;
      const index = await catalogSource.discovered(
        catalog.models.map((model) => ({ id: model.id, label: model.label })),
        catalog.defaultModel,
      );

      return {
        ...catalog,
        models: [...index.paseoModels],
        defaultModel: index.defaultModelId ?? catalog.defaultModel,
        defaultThinkingOption: index.defaultThinkingOptionId ?? catalog.defaultThinkingOption,
      };
    },

    async configure(change, context) {
      const liveCatalog = context.catalog();
      const index = catalogSource.seen(
        liveCatalog.models.map((m) => ({ id: m.id, label: m.label })),
      );
      const state = sessionStateFor(context.sessionId);

      if (change.target === "model") {
        if (change.value === FUSION_MODEL_ID) {
          const pairing = resolveFusionPairing(index, state.leadId, state.sidekickId);
          if (!pairing) {
            throw new Error("このアカウントでは Fusion を使えません");
          }
          state.leadId = pairing.leadId;
          state.sidekickId = pairing.sidekickId;
          await context.config.set("model", pairing.acpModelId);
          return "handled";
        }
        if (change.value && change.value.startsWith("fusion-")) {
          const parsed =
            index.fusionByAcpId.get(change.value) ?? parseFusionNativeModelId(change.value);
          if (parsed) {
            state.leadId = parsed.leadId;
            state.sidekickId = parsed.sidekickId;
          }
          state.desiredThinking = undefined;
          state.desiredSpeed = undefined;
          await context.config.set("model", change.value);
          return "handled";
        }
        state.desiredThinking = undefined;
        state.desiredSpeed = undefined;
        return "pass";
      }

      if (
        change.target === "setting" &&
        (change.id === OPTION_FUSION_LEAD || change.id === OPTION_FUSION_SIDEKICK)
      ) {
        const nextValue = typeof change.value === "string" && change.value.length > 0 ? change.value : undefined;
        if (change.id === OPTION_FUSION_LEAD) {
          state.leadId = nextValue;
        } else {
          state.sidekickId = nextValue;
        }

        const currentValues = await context.config.read();
        const activeNativeModel =
          typeof currentValues.model === "string" ? currentValues.model : undefined;
        if (!activeNativeModel || !activeNativeModel.startsWith("fusion-")) {
          // Non-Fusion session: store preference quietly without failing session.open.
          return "handled";
        }

        const activeParsed =
          index.fusionByAcpId.get(activeNativeModel) ?? parseFusionNativeModelId(activeNativeModel);
        const leadId = state.leadId ?? activeParsed?.leadId;
        const sidekickId = state.sidekickId ?? activeParsed?.sidekickId;
        const pairing = resolveFusionPairing(index, leadId, sidekickId);
        if (!pairing) return "handled";

        state.leadId = pairing.leadId;
        state.sidekickId = pairing.sidekickId;
        await applyFusionPairing(context, state, pairing.acpModelId, {
          preserveThinking: true,
          preserveSpeed: true,
        });
        return "handled";
      }

      if (change.target === "thinking") {
        if (change.value === null) {
          state.desiredThinking = undefined;
          return "handled";
        }
        state.desiredThinking = change.value;
        const available = context.catalog().thinkingOptions ?? [];
        if (available.length === 0 || !available.some((opt) => opt.id === change.value)) {
          // Model does not expose this effort level (e.g. Adaptive or Gemini 4 Neon Fusion).
          return "handled";
        }
        await context.config.set("thought_level", change.value);
        return "handled";
      }

      if (change.target === "setting" && change.id === OPTION_SPEED) {
        const targetSpeed = change.value === null ? "standard" : String(change.value);
        state.desiredSpeed = targetSpeed;
        const currentValues = await context.config.read();
        if (!("speed" in currentValues)) {
          return "handled";
        }
        if (currentValues.speed === targetSpeed) {
          return "handled";
        }
        try {
          await context.config.set("speed", targetSpeed);
        } catch {
          // Ignore unsupported speed value when switching models with different speed tiers.
        }
        return "handled";
      }

      return "pass";
    },

    config(configState, context): ProviderConfigState {
      const index = catalogSource.seen(
        configState.models.map((model) => ({ id: model.id, label: model.label })),
      );
      const state = sessionStateFor(context.sessionId);
      const nativeModel = configState.model;
      const baseSettings = (configState.settings ?? []).filter(
        (setting) => setting.id !== OPTION_FUSION_LEAD && setting.id !== OPTION_FUSION_SIDEKICK,
      );

      if (nativeModel && nativeModel.startsWith("fusion-") && index.uiCatalog.fusion) {
        const parsed =
          index.fusionByAcpId.get(nativeModel) ?? parseFusionNativeModelId(nativeModel);
        const leadId = parsed?.leadId ?? state.leadId ?? index.uiCatalog.fusion.defaultLeadId;
        const sidekickId =
          parsed?.sidekickId ?? state.sidekickId ?? index.uiCatalog.fusion.defaultSidekickId;
        state.leadId = leadId;
        state.sidekickId = sidekickId;

        const leadEntry =
          index.leadsById.get(leadId) ?? index.uiCatalog.fusion.leads[0];
        const validSidekickIds = leadEntry?.sidekickIds ?? [];
        const sidekickOptions = validSidekickIds
          .map((id) => index.sidekicksById.get(id))
          .filter((item): item is NonNullable<typeof item> => item !== undefined)
          .map((item) => ({ value: item.id, label: item.label }));

        const fusionSettings: ProviderSetting[] = [
          {
            type: "select",
            id: OPTION_FUSION_LEAD,
            label: "リード",
            description: "計画と推論を担当するモデル",
            value: leadId,
            options: index.uiCatalog.fusion.leads.map((lead) => ({
              value: lead.id,
              label: lead.label,
            })),
          },
          {
            type: "select",
            id: OPTION_FUSION_SIDEKICK,
            label: "サイドキック",
            description: "実装を担当する低コストのモデル",
            value: sidekickId,
            options:
              sidekickOptions.length > 0
                ? sidekickOptions
                : index.uiCatalog.fusion.sidekicks.map((sk) => ({
                    value: sk.id,
                    label: sk.label,
                  })),
          },
          ...baseSettings,
        ];

        return {
          ...configState,
          model: FUSION_MODEL_ID,
          models: [...index.paseoModels],
          settings: fusionSettings,
        };
      }

      return {
        ...configState,
        models: [...index.paseoModels],
        settings: baseSettings,
      };
    },
  };
}
