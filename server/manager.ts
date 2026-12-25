import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { authStatus, login } from './auth.ts';
import { compare, pending, probeKnownMigrations, readMigrations } from './database.ts';
import { fetchRelease, installRelease, refreshEntry, removeVersion, versionsOnDisk, type InstallDeps, type Release } from './install.ts';
import { bridgeConfigs, channelPaths, compareVersions, databasePath, type Env } from './paths.ts';
import { readState, updateChannel, updateState, type ChannelState, type Migration } from './state.ts';
import type { ChannelId, CliStatus, Compatibility } from '../shared/contract.ts';

type Operation = CliStatus['operation'];
export type ManagerDeps = {
  env?: Env; note?: (line: string) => void;
  release?: (channel: ChannelId) => Promise<Release>; install?: Partial<InstallDeps>;
  probe?: (exe: string, channel: ChannelId) => Promise<Migration[]>; auth?: (exe: string) => Promise<CliStatus['auth']>;
  login?: typeof login;
};
const message = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 400);
const LATEST_MS = 60 * 60e3; const AUTH_MS = 60e3;

/** Null: a config exists but cannot be read, so nothing may be removed. */
function pinnedByBridge(env: Env): Set<string> | null {
  try { return new Set(bridgeConfigs(env).filter((f) => existsSync(f)).map((f) => resolve(String(JSON.parse(readFileSync(f, 'utf8')).agent?.exe ?? '')).toLowerCase())); } catch { return null; }
}

export function createManager(d: ManagerDeps = {}) {
  const env = d.env ?? process.env;
  const op: Operation = { running: null, progress: null, loginUrl: null, lastResult: null, log: [] };
  let abort: AbortController | null = null;
  const latest = new Map<ChannelId, { at: number; release: Release | null; error: string | null }>();
  const auth = new Map<string, { at: number; value: CliStatus['auth'] }>();
  const probe = d.probe ?? ((exe: string, c: ChannelId) => probeKnownMigrations(exe, c, env));
  const log = (line: string) => { op.log.push(`${new Date().toLocaleTimeString('ja-JP')} ${line}`); if (op.log.length > 50) op.log.shift(); d.note?.(line); };

  const usable = (c: ChannelId, v: string | null): v is string => !!v && existsSync(channelPaths(c, env).exe(v));
  /** The version in use; adopts one that the official installer placed. */
  function current(c: ChannelId): ChannelState {
    const s = readState(env).channels[c];
    if (usable(c, s.active)) return s;
    const found = versionsOnDisk(c, env)[0] ?? null;
    if (found === s.active) return s;
    return updateChannel(c, (x) => { x.active = found; x.exe = found && channelPaths(c, env).exe(found); if (x.previous === found) x.previous = null; }, env);
  }
  /** The executable of the version in use on a channel. Sessions that are already running keep theirs. */
  function exeOf(c: ChannelId): string | null { const s = current(c); return usable(c, s.active) ? channelPaths(c, env).exe(s.active) : null; }
  const activeExe = () => exeOf(readState(env).channel);

  async function known(c: ChannelId, v: string): Promise<Migration[]> {
    const have = readState(env).channels[c].known[v]; if (have) return have;
    const found = await probe(channelPaths(c, env).exe(v), c);
    updateChannel(c, (x) => { x.known[v] = found; }, env); return found;
  }
  async function canOpen(c: ChannelId, v: string): Promise<Compatibility> {
    try { return compare(await readMigrations(databasePath(c, env)), await known(c, v)); } catch (e) { return { state: 'unknown', detail: `会話 DB との互換性を確認できません: ${message(e)}` }; }
  }
  async function release(c: ChannelId, force = false): Promise<Release> {
    const hit = latest.get(c);
    if (!force && hit && Date.now() - hit.at < LATEST_MS) { if (hit.release) return hit.release; throw new Error(hit.error ?? ''); }
    try {
      const r = await (d.release ?? ((x) => fetchRelease(channelPaths(x, env).manifestUrl)))(c);
      latest.set(c, { at: Date.now(), release: r, error: null }); return r;
    } catch (e) { latest.set(c, { at: Date.now(), release: null, error: message(e) }); throw e; }
  }

  async function status(refresh = false): Promise<CliStatus> {
    const c = readState(env).channel; const s = current(c); const p = channelPaths(c, env);
    let newest: string | null = null; let problem: string | null = null;
    try { newest = (await release(c, refresh)).version; } catch (e) { problem = message(e); }
    let login: CliStatus['auth'] = 'unknown';
    if (usable(c, s.active)) {
      const exe = p.exe(s.active); const hit = auth.get(exe);
      if (!refresh && hit && Date.now() - hit.at < AUTH_MS) login = hit.value;
      else { login = await (d.auth ?? ((e) => authStatus(e, env)))(exe); auth.set(exe, { at: Date.now(), value: login }); }
    }
    // While something runs, the version set may be changing: do not start another CLI for the check.
    const previous = usable(c, s.previous) ? { version: s.previous, rollback: op.running ? { state: 'unknown' as const, detail: '処理中です' } : await canOpen(c, s.previous) } : null;
    return {
      channel: c, root: p.root, active: s.active, latest: newest, skipped: s.skipped, previous, auth: login, problem,
      updateAvailable: !!newest && newest !== s.skipped && (!s.active || compareVersions(newest, s.active) > 0),
      operation: { ...op, log: [...op.log] },
    };
  }

  function begin(kind: NonNullable<Operation['running']>, work: (signal: AbortSignal) => Promise<void>): { started: boolean; done: Promise<void> } {
    if (op.running) return { started: false, done: Promise.resolve() };
    Object.assign(op, { running: kind, progress: null, loginUrl: null, lastResult: null, log: [] });
    abort = new AbortController(); const { signal } = abort;
    const done = work(signal).then(() => { op.lastResult = 'ok'; }, (e) => { op.lastResult = 'failed'; log(signal.aborted ? '中止しました' : message(e)); })
      .finally(() => { op.running = null; op.progress = null; op.loginUrl = null; abort = null; });
    return { started: true, done };
  }

  function activate(c: ChannelId, version: string, previous: string | null, skipped: string | null) {
    updateChannel(c, (x) => { x.active = version; x.exe = channelPaths(c, env).exe(version); x.previous = previous; x.skipped = skipped; }, env);
    // `bin\` is only for terminals; Paseo starts the version folder directly.
    try { refreshEntry(c, version, env); } catch (e) { log(`端末用の実行ファイルは更新できませんでした: ${message(e)}`); }
  }

  const install = () => begin('install', async (signal) => {
    const c = readState(env).channel; const r = await release(c, true); const before = current(c);
    if (usable(c, before.active) && compareVersions(r.version, before.active) <= 0) { log(`${before.active} は最新です`); return; }
    const added = await installRelease(c, r, { env, signal, log, progress: (t) => { op.progress = t; }, ...d.install });
    if (added) updateChannel(c, (x) => { if (!x.installed.includes(r.version)) x.installed.push(r.version); }, env);
    try {
      const applied = await readMigrations(databasePath(c, env)); const next = await known(c, r.version); const fit = compare(applied, next);
      if (fit.state === 'blocked') throw new Error(`${fit.detail}。この版には切り替えません`);
      const old = usable(c, before.active) ? new Set((await known(c, before.active)).map(([v]) => v)) : null;
      const add = old ? pending(applied, next).filter((v) => !old.has(v)) : [];
      if (add.length) log(`この版は初回起動時に会話 DB の形式を変更します(${add.map((v) => `V${v}`).join(', ')})。変更後は旧版に戻せません`);
    } catch (e) { if (/切り替えません/.test(message(e))) throw e; log(`会話 DB の確認ができませんでした: ${message(e)}`); }
    signal.throwIfAborted();
    activate(c, r.version, usable(c, before.active) ? before.active : null, null); log(`${r.version} に切り替えました。実行中のセッションは旧版のまま続きます`);
    const s = readState(env).channels[c];
    const pins = pinnedByBridge(env);
    for (const v of s.installed.filter((x) => x !== s.active && x !== s.previous)) {
      if (!pins || pins.has(resolve(channelPaths(c, env).exe(v)).toLowerCase())) { log(`古い版 ${v} は Devin ACP Bridge が使用中の可能性があるため残しました`); continue; }
      if (removeVersion(c, v, env)) { updateChannel(c, (x) => { x.installed = x.installed.filter((i) => i !== v); delete x.known[v]; }, env); log(`古い版 ${v} を削除しました`); }
      else log(`古い版 ${v} は使用中のため残しました`);
    }
  });

  const rollback = () => begin('rollback', async () => {
    const c = readState(env).channel; const s = current(c);
    if (!usable(c, s.active) || !usable(c, s.previous)) throw new Error('戻せる版がありません');
    const fit = await canOpen(c, s.previous);                     // checked again here: the database may have changed since the screen was drawn
    if (fit.state !== 'ok') throw new Error(fit.detail);
    const forward = compareVersions(s.previous, s.active) > 0;    // the previous version can also be the newer one, after a rollback
    activate(c, s.previous, s.active, forward ? null : s.active); log(`${s.previous} に切り替えました`);
  });

  const signIn = () => begin('login', async (signal) => {
    const exe = activeExe(); if (!exe) throw new Error('先に CLI を取得してください');
    log('ブラウザーでログインしてください'); auth.clear();
    try { await (d.login ?? login)(exe, AbortSignal.any([signal, AbortSignal.timeout(10 * 60e3)]), (u) => { op.loginUrl = u; }, env); } finally { auth.clear(); }
    log('ログインしました');
  });

  function setChannel(channel: ChannelId) { if (op.running) throw new Error('処理が終わってから切り替えてください'); updateState((s) => { s.channel = channel; }, env); }
  return { status, activeExe, exeOf, install, rollback, login: signIn, setChannel, release, current, cancel: () => abort?.abort() };
}
export type Manager = ReturnType<typeof createManager>;
