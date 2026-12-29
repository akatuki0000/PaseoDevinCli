import { runAcpProvider, type AcpTransformer } from '@getpaseo/plugin/server/acp';
import type { ProviderConnection, ProviderConnectRequest, ProviderInput, ProviderInstallation, ProviderLaunch, ProviderRegistration } from '@getpaseo/plugin/server/provider';
import { DEVIN_PROVIDER_ID } from '../shared/catalog.ts';
import { createCatalog, listCliModels, type Catalog } from './catalog.ts';
import { CODEMAP, codemapTransformer, withCodemap } from './codemap.ts';
import { createDevinTransformer } from './fusion.ts';
import { cliEnv, compareVersions, databasePath } from './paths.ts';
import { connectRouted, type Target } from './router.ts';
import { readState } from './state.ts';
import { SWE_CHECK, sweCheckTransformer, withSweCheck } from './swe-check.ts';
import { withUsage } from './usage.ts';
import type { Manager } from './manager.ts';

export const SWE_CHECK_PROVIDER_ID = 'devin-cli-swe-check';
export const CODEMAP_PROVIDER_ID = 'devin-cli-codemap';
/** Paseo keeps the model list on disk. Raise this when the list is built differently. */
const CATALOG_FORMAT = 'families-1';
const NOT_INSTALLED = 'Devin CLI がありません。設定 > プラグイン > Devin CLI から取得してください';
// In-process: a background daemon of the old version would otherwise keep serving new sessions after an update.
const ARGS = ['acp', '--process-model', 'in-process'];

/** One of Devin's dedicated agents, shown with a single model. */
type Only = { transformer: AcpTransformer; prepare: (input: ProviderInput) => ProviderInput };
type Variant = { id: string; label: string; description: string; args: string[]; only?: Only };
const later = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref(); });

function create(manager: Manager, v: Variant, catalogs: (exe: string) => Catalog, note: (line: string) => void): ProviderRegistration {
  const acpFor = (transformers: AcpTransformer[]) => runAcpProvider({
    id: v.id, label: v.label, description: v.description, command: ['devin', ...v.args], acpOptions: { startupTimeoutMs: 30_000 }, transformers,
  });
  const acp = acpFor([]);
  const launch = (exe: string): ProviderLaunch => ({ command: exe, args: [...v.args], env: Object.fromEntries(Object.entries(cliEnv()).filter((e): e is [string, string] => typeof e[1] === 'string')) });
  // The executable changes with every update, so no fixed `command` is declared; the router chooses it for each conversation.
  const { command: _placeholder, instance: _instance, ...rest } = acp;
  // Each version has its own model list, and each channel its own database.
  const open = (request: ProviderConnectRequest) => async (t: Target): Promise<ProviderConnection> => {
    const catalog = catalogs(t.exe); const fusion = v.only ? null : createDevinTransformer(catalog);
    const [connection] = await Promise.all([
      acpFor([fusion ?? v.only!.transformer]).connect({ ...request, launch: launch(t.exe) }),
      Promise.race([catalog.load().catch((e: Error) => note(e.message)), later(5000)]),
    ]);
    return withUsage(connection, request.capabilities.includes('session.metrics'), { file: databasePath(t.channel), pricing: catalog.pricing, note, onClosed: (id) => fusion?.forget(id) });
  };
  return {
    ...rest,
    status: async () => (manager.exeOf('next') || manager.exeOf('stable') ? { available: true } : { available: false, diagnostic: NOT_INSTALLED }),
    getCatalogCacheKey: async (options) => { const exe = manager.activeExe(); const key = exe && await acp.getCatalogCacheKey?.({ ...options, launch: launch(exe) }); return key ? `${CATALOG_FORMAT}:${key}` : undefined; },
    connect: async (request) => {
      const c = await connectRouted({ selected: () => readState().channel, exe: manager.exeOf, connect: open(request), notInstalled: NOT_INSTALLED });
      const { only } = v; return only ? { ...c, send: (input) => c.send(only.prepare(input)) } : c;
    },
  };
}

const installation = (manager: Manager): ProviderInstallation => ({
  inspect: async () => { const v = manager.current(readState().channel).active; return v ? { status: 'installed', version: v } : { status: 'not_installed' }; },
  checkForUpdates: async ({ installedVersion }) => {
    const r = await manager.release(readState().channel, true);
    return installedVersion && compareVersions(r.version, installedVersion) <= 0 ? { status: 'current' } : { status: 'available', versions: [r.version] };
  },
  update: async ({ report }) => {
    const run = manager.install(); if (!run.started) return { status: 'failed', message: '別の処理が実行中です' };
    await run.done; const { operation } = await manager.status();
    for (const line of operation.log) report({ type: 'message', text: `${line}\n` });
    return operation.lastResult === 'ok' ? { status: 'succeeded' } : { status: 'failed', message: operation.log.at(-1) ?? '更新できませんでした' };
  },
});

export function createProviders(manager: Manager, note: (line: string) => void = () => {}) {
  const known = new Map<string, Catalog>();
  const catalogs = (exe: string) => { let c = known.get(exe); if (!c) known.set(exe, c = createCatalog(() => listCliModels(exe))); return c; };
  return {
    registrations: [
      { ...create(manager, { id: DEVIN_PROVIDER_ID, label: 'Devin (CLI)', description: 'Devin CLI over ACP', args: ARGS }, catalogs, note), installation: installation(manager) },
      create(manager, { id: SWE_CHECK_PROVIDER_ID, label: 'Devin SWE-check', description: "Devin's code review agent", args: [...ARGS, '--agent-type', 'review', '--model', SWE_CHECK], only: { transformer: sweCheckTransformer, prepare: withSweCheck } }, catalogs, note),
      create(manager, { id: CODEMAP_PROVIDER_ID, label: 'Devin Codemap', description: "Devin's code map agent", args: [...ARGS, '--agent-type', CODEMAP], only: { transformer: codemapTransformer, prepare: withCodemap } }, catalogs, note),
    ] satisfies ProviderRegistration[],
    /** For the model picker: the version that a new conversation would use. */
    catalog(refresh?: boolean) { const exe = manager.activeExe(); if (!exe) throw new Error(NOT_INSTALLED); return catalogs(exe).ui(refresh); },
  };
}
