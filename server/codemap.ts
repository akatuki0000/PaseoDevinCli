// Devin's codemap agent picks its own model and offers no model setting. Paseo needs one entry to show, so this names the agent itself.
import type { AcpTransformer } from '@getpaseo/plugin/server/acp';
import type { ProviderInput, ProviderModel } from '@getpaseo/plugin/server/provider';

export const CODEMAP = 'codemap';
const MODEL: ProviderModel = { id: CODEMAP, label: 'Codemap', description: 'コードの処理の流れを説明する専用エージェント(モデルは Devin が選択)', isDefault: true };
/** A model setting means that Devin started its ordinary agent. */
function check(settings: Record<string, unknown>) {
  if (settings['model'] !== undefined) throw new Error('Codemap を使えません。Devin CLI は通常のエージェントで起動しました。Codemap の提供状況が変わった可能性があります');
}

export const codemapTransformer: AcpTransformer = {
  async discover(catalog, { config }) {
    check(await config.read()); return { ...catalog, models: [MODEL], defaultModel: CODEMAP, thinkingOptions: [], defaultThinkingOption: undefined };
  },
  async configure(change, { config }) {
    if (change.target !== 'model') return 'pass';
    if (change.value !== null && change.value !== CODEMAP) throw new Error('このプロバイダで使えるのは Codemap だけです');
    check(await config.read()); return 'handled';
  },
  config: (state) => ({ ...state, models: [MODEL] }),
};
/** Paseo may leave the model out; naming it makes the check above run for every conversation. */
export const withCodemap = (input: ProviderInput): ProviderInput => (input.type === 'session.open' && !input.config.model ? { ...input, config: { ...input.config, model: CODEMAP } } : input);
