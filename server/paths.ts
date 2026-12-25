// The official layout of the Devin CLI on Windows (https://static.devin.ai/<channel>/setup.ps1).
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ChannelId } from '../shared/contract.ts';

export type Env = NodeJS.ProcessEnv;
export const CHANNELS = {
  next: { subdir: 'cli-next', entry: 'devin-next.exe' },
  stable: { subdir: 'cli', entry: 'devin.exe' },
} as const satisfies Record<ChannelId, { subdir: string; entry: string }>;

const need = (value: string | undefined, name: string) => { if (!value) throw new Error(`${name} が設定されていません`); return value; };

// Versions come from the network and become folder names.
export const isVersion = (v: unknown): v is string => typeof v === 'string' && /^\d+(\.\d+){1,3}$/.test(v);
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number); const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d; }
  return 0;
}

export function channelPaths(channel: ChannelId, env: Env = process.env) {
  const c = CHANNELS[channel];
  // PASEO_DEVIN_CLI_BASE replaces %LOCALAPPDATA% in tests.
  const root = join(env['PASEO_DEVIN_CLI_BASE'] || need(env['LOCALAPPDATA'], 'LOCALAPPDATA'), 'devin', c.subdir);
  const versions = join(root, '_versions');
  return {
    root, versions,
    entryDir: join(root, 'bin'), entryExe: join(root, 'bin', c.entry),
    versionDir: (v: string) => join(versions, v),
    exe: (v: string) => join(versions, v, 'bin', 'devin.exe'),
    manifestUrl: `https://static.devin.ai/${c.subdir}/current/manifest.json`,
  };
}
/** DEVIN_SESSIONS_DIR is the CLI's own option; it adds the channel folder below it. */
export const databasePath = (channel: ChannelId, env: Env = process.env) =>
  join(env['DEVIN_SESSIONS_DIR'] || join(need(env['APPDATA'], 'APPDATA'), 'devin'), CHANNELS[channel].subdir, 'sessions.db');
/** Read by the other plugins to find the CLI in use. */
export const stateFile = (env: Env = process.env) => join(env['PASEO_DEVIN_CLI_STATE_DIR'] || join(homedir(), '.paseo-devin-cli'), 'state.json');

/** The configs of Devin ACP Bridge, which pins one version until it has certified the next one. */
export const bridgeConfigs = (env: Env = process.env) => {
  const dir = env['DAB_STATE_DIR'] || join(env['USERPROFILE'] || homedir(), '.devin-acp-bridge'); return [join(dir, 'dab.json'), join(dir, 'review', 'dab.json')];
};

/** The Devin CLI's environment: never look like a child of Devin Desktop. */
export function cliEnv(env: Env = process.env, extra: Env = {}): Env {
  const out: Env = { ...env, ...extra }; delete out['WINDSURF_EXT_HOST_PID']; return out;
}
