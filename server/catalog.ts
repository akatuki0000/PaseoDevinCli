// The models of one CLI version: Devin's live list combined with the prices and effort levels of `devin models list`.
import { execFile } from 'node:child_process';
import { cliEnv } from './paths.ts';
import { buildPricingIndex, type ModelPricingIndex } from './cost.ts';
import { buildDevinCatalogIndex, devinCliModelsOutputSchema, parseFusionNativeModelId, type AcpModelOption, type DevinCatalogIndex, type DevinCliModelsOutput } from './models.ts';
import type { DevinUiCatalog } from '../shared/catalog.ts';

const FRESH_MS = 10 * 60e3;
export const listCliModels = (exe: string) => new Promise<DevinCliModelsOutput>((ok, no) => {
  execFile(exe, ['models', 'list', '--format', 'json'], { env: cliEnv(), windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (e, out) => {
    if (e) return no(new Error('Devin CLI からモデルの情報を取得できません'));
    try { ok(devinCliModelsOutputSchema.parse(JSON.parse(out))); } catch { no(new Error('Devin CLI のモデル情報の形式が変わっています')); }
  });
});

export function createCatalog(list: () => Promise<DevinCliModelsOutput>) {
  let live: { models: readonly AcpModelOption[]; defaultModel?: string } | null = null;
  let cli: DevinCliModelsOutput | null = null; let at = 0; let loading: Promise<void> | null = null;
  let built: { live: unknown; cli: unknown; index: DevinCatalogIndex } | null = null;
  let priced: { cli: unknown; index: ModelPricingIndex } | null = null;

  /** Without the prices and effort levels the live list still works, so a failure is only reported to a caller that asks. */
  const load = (force = false): Promise<void> => {
    if (!force && cli && Date.now() - at < FRESH_MS) return Promise.resolve();
    return loading ??= list().then((x) => { cli = x; at = Date.now(); }).finally(() => { loading = null; });
  };
  function index(): DevinCatalogIndex {
    if (built?.live === live && built.cli === cli) return built.index;
    const source = live ?? { models: cli ? fromCli(cli) : [] };
    built = { live, cli, index: buildDevinCatalogIndex({ acpModels: source.models, acpDefaultModel: 'defaultModel' in source ? source.defaultModel : undefined, cliModels: cli }) };
    return built.index;
  }
  return {
    load, index,
    pricing(): ModelPricingIndex { if (!priced || priced.cli !== cli) priced = { cli, index: buildPricingIndex(cli) }; return priced.index; },
    /** A discovery saw the account's models and default. */
    async discovered(models: readonly AcpModelOption[], defaultModel?: string) { live = { models, defaultModel }; await load().catch(() => undefined); return index(); },
    /** A conversation reports the same list, but its model is not the default. */
    seen(models: readonly AcpModelOption[]) { if (!live && models.length) live = { models }; return index(); },
    async ui(refresh = false): Promise<DevinUiCatalog> { await load(refresh).catch((e) => { if (refresh || !live) throw e; }); return index().uiCatalog; },
  };
}
export type Catalog = ReturnType<typeof createCatalog>;

/** Before the first discovery: one entry per family, one per Fusion pair, as Devin's live list has them. */
function fromCli(cli: DevinCliModelsOutput): AcpModelOption[] {
  const pairs = new Set<string>();
  return cli.families.flatMap((family): AcpModelOption[] => {
    if (family.family_uid !== 'fusion') { const v = family.variants[0]; return v ? [{ id: v.model_uid, label: family.family_label }] : []; }
    return family.variants.flatMap((v) => {
      const p = /-fast(-|$)|-(priority|lightning)(-|$)/.test(v.model_uid) ? null : parseFusionNativeModelId(v.model_uid); if (!p) return [];
      const key = `${p.leadId}::${p.sidekickId}`; if (pairs.has(key)) return []; pairs.add(key); return [{ id: v.model_uid, label: v.label }];
    });
  });
}
