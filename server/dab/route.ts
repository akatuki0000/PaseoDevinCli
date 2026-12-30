// When a conversation runs behind the Devin ACP Bridge: the proxy is the only way a profile's instructions reach Devin.
import { existsSync, readFileSync } from 'node:fs';
import type { ChannelId } from '../../shared/contract.ts';
import { channelOf } from './cli.ts';
import { findExe, mainConfig } from './status.ts';

export type Bridge = { config: string; exe: string; channel: ChannelId | null; sha: string; revert: boolean };
/** Read on every use: the setup and the update rewrite the file while the plugin runs. Null until the bridge is set up. */
export function readBridge(stateDir: string, env: NodeJS.ProcessEnv = process.env): Bridge | null {
  const config = mainConfig(stateDir, env);
  if (!existsSync(config)) return null;
  let raw: any = {};
  try { raw = JSON.parse(readFileSync(config, 'utf8')); } catch { /* the proxy reports a broken file to the user */ }
  const name = typeof raw.agent?.exe === 'string' && raw.agent.exe ? raw.agent.exe : 'devin';
  const exe = findExe(name, env) ?? name;
  return { config, exe, channel: channelOf(exe), sha: String(raw.agent?.sha256 ?? ''), revert: raw.allowMessageRevert === true };
}
