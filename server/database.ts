// Can a CLI version open the session database? The CLI records every applied migration in refinery_schema_history. The set a version knows is
// read from a new, empty database that the version creates itself in a temporary folder; the real database is only ever opened read-only.
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHANNELS, cliEnv, type Env } from './paths.ts';
import type { ChannelId, Compatibility } from '../shared/contract.ts';
import type { Migration } from './state.ts';

/** `null`: there is no database yet. Throws if it cannot be read. */
export async function readMigrations(file: string): Promise<Migration[] | null> {
  if (!existsSync(file)) return null;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 1000');
    const rows = db.prepare('SELECT version, checksum FROM refinery_schema_history ORDER BY version').all() as { version: number; checksum: string }[];
    if (!rows.length) throw new Error('変更履歴が空です');
    return rows.map((r) => [Number(r.version), String(r.checksum)]);
  } finally { db.close(); }
}

export async function probeKnownMigrations(exe: string, channel: ChannelId, env: Env = process.env): Promise<Migration[]> {
  const dir = mkdtempSync(join(tmpdir(), 'paseo-devin-cli-'));
  try {
    await new Promise<void>((ok) => {
      // The exit code does not matter (it may ask for a login); the created database does.
      execFile(exe, ['ls', '--format', 'json', '--process-model', 'in-process'], { cwd: dir, env: cliEnv(env, { DEVIN_SESSIONS_DIR: dir }), windowsHide: true, timeout: 30_000 }, () => ok());
    });
    const known = await readMigrations(join(dir, CHANNELS[channel].subdir, 'sessions.db'));
    if (!known) throw new Error('確認用の DB が作られませんでした');
    return known;
  } finally { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* left in the temp folder */ } }
}

export function compare(applied: Migration[] | null, known: Migration[]): Compatibility {
  if (!applied) return { state: 'ok', detail: '会話 DB はまだありません' };
  const sums = new Map(known);
  const foreign = applied.filter(([v, sum]) => sums.get(v) !== sum);
  return foreign.length
    ? { state: 'blocked', detail: `会話 DB に、この版が知らない変更があります(${foreign.map(([v]) => `V${v}`).join(', ')})` }
    : { state: 'ok', detail: '会話 DB の形式はこの版で開けます' };
}
/** Migrations that `known` would add on first start. */
export const pending = (applied: Migration[] | null, known: Migration[]) => {
  const have = new Set((applied ?? []).map(([v]) => v)); return applied ? known.filter(([v]) => !have.has(v)).map(([v]) => v) : [];
};
