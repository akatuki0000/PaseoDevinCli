// Download -> SHA-256 -> unpack -> signature -> start check -> move into place. Nothing that is in use changes before the last step.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { channelPaths, cliEnv, compareVersions, isVersion, type Env } from './paths.ts';
import type { ChannelId } from '../shared/contract.ts';

const MAX_BYTES = 1024 ** 3;
const manifestSchema = z.object({
  version: z.string().refine(isVersion, '版の形式が不正です'),
  platforms: z.record(z.string(), z.object({ url: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/i) })),
});
export type Release = { version: string; url: string; sha256: string };
export type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export function parseManifest(json: unknown, arch: string = process.arch): Release {
  const m = manifestSchema.parse(json);
  const p = m.platforms[arch === 'arm64' ? 'aarch64-pc-windows' : 'x86_64-pc-windows'];
  if (!p) throw new Error('この PC 用の配布ファイルがありません');
  const url = new URL(p.url);
  if (url.protocol !== 'https:' || url.hostname !== 'static.devin.ai') throw new Error(`想定外の配布元です: ${url.hostname}`);
  return { version: m.version, url: url.href, sha256: p.sha256.toLowerCase() };
}
export async function fetchRelease(url: string, get: Fetch = fetch): Promise<Release> {
  const r = await get(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`版の情報を取得できません(HTTP ${r.status})`);
  return parseManifest(await r.json());
}

const run = (cmd: string, args: string[], env: Env, timeout: number, signal?: AbortSignal) => new Promise<string>((ok, no) => {
  execFile(cmd, args, { env, windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024, ...(signal ? { signal } : {}) },
    (e, out, err) => (e ? no(new Error(`${cmd}: ${(err || e.message).trim().slice(0, 300)}`)) : ok(out)));
});
const system32 = (...p: string[]) => join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', ...p);

export async function verifySignature(exe: string): Promise<void> {
  const env: Env = { ...process.env, DEVIN_CLI_VERIFY: exe }; delete env['PSModulePath'];   // PowerShell 7's module path breaks Windows PowerShell
  const out = await run(system32('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
    '$s = Get-AuthenticodeSignature -LiteralPath $env:DEVIN_CLI_VERIFY; "$($s.Status)|$($s.SignerCertificate.Subject)"'], env, 60_000);
  const line = out.trim();
  if (!line.startsWith('Valid|') || !line.includes('O="Exafunction, Inc."')) throw new Error(`署名を確認できません: ${line.slice(0, 160)}`);
}
/** `--version` does not open the session database. */
export async function exeVersion(exe: string, env: Env = process.env): Promise<string> {
  const v = /\b(\d+(?:\.\d+){1,3})\b/.exec(await run(exe, ['--version'], cliEnv(env), 30_000))?.[1];
  if (!v) throw new Error('版を確認できません'); return v;
}

export type InstallDeps = {
  env?: Env; signal: AbortSignal; log: (line: string) => void; progress: (text: string | null) => void;
  get?: Fetch; verify?: (exe: string) => Promise<void>; version?: (exe: string) => Promise<string>; unpack?: (zip: string, dir: string) => Promise<void>;
};
const unzip = (signal: AbortSignal) => async (zip: string, dir: string) => { await run(system32('tar.exe'), ['-xf', zip, '-C', dir], process.env, 180_000, signal); };
const removeQuietly = (path: string) => { try { rmSync(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); return true; } catch { return false; } };

/** Windows can hold a program for some seconds after it ran (virus scan), and then refuses to move its folder. */
export async function moveWhenFree(from: string, to: string, signal: AbortSignal, waitMs = 30_000, rename: typeof renameSync = renameSync): Promise<void> {
  for (const end = Date.now() + waitMs; ;) {
    try { return rename(from, to); } catch (e) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '') || Date.now() > end) throw e;
      await sleep(250, undefined, { signal });
    }
  }
}

/** Returns true if files were added; false if a valid copy of the version was already there. */
export async function installRelease(channel: ChannelId, r: Release, d: InstallDeps): Promise<boolean> {
  const p = channelPaths(channel, d.env);
  const verify = d.verify ?? verifySignature; const version = d.version ?? ((exe: string) => exeVersion(exe, d.env));
  const check = async (exe: string) => {
    await verify(exe);
    const v = await version(exe); if (v !== r.version) throw new Error(`版が一致しません(想定 ${r.version}、実際 ${v})`);
  };
  if (existsSync(p.exe(r.version))) { d.log(`${r.version} は配置済みです。確認します`); await check(p.exe(r.version)); return false; }
  if (existsSync(p.versionDir(r.version))) throw new Error(`中身が不完全なフォルダーがあります: ${p.versionDir(r.version)}`);
  mkdirSync(p.versions, { recursive: true });
  const work = join(p.versions, `.paseo-${randomUUID()}`); const zip = join(work, 'cli.zip'); const out = join(work, 'out');
  mkdirSync(out, { recursive: true });
  try {
    d.log(`${r.version} をダウンロードしています`);
    const res = await (d.get ?? fetch)(r.url, { signal: d.signal });
    if (!res.ok || !res.body) throw new Error(`ダウンロードできません(HTTP ${res.status})`);
    const total = Number(res.headers.get('content-length')) || 0; const hash = createHash('sha256'); let size = 0;
    await pipeline(Readable.fromWeb(res.body as any), async function* (source) {
      for await (const chunk of source) {
        size += chunk.length; if (size > MAX_BYTES) throw new Error('ファイルが大きすぎます');
        hash.update(chunk); d.progress(total ? `${Math.floor((size / total) * 100)}%` : `${Math.floor(size / 1048576)} MB`); yield chunk;
      }
    }, createWriteStream(zip), { signal: d.signal });
    d.progress(null);
    if (hash.digest('hex') !== r.sha256) throw new Error('SHA-256 が公式の値と一致しません');
    d.log('SHA-256 が一致しました。展開しています');
    await (d.unpack ?? unzip(d.signal))(zip, out);
    const exe = join(out, 'bin', 'devin.exe'); if (!existsSync(exe)) throw new Error('devin.exe が含まれていません');
    await check(exe); d.log('署名と起動を確認しました');
    d.signal.throwIfAborted();
    await moveWhenFree(out, p.versionDir(r.version), d.signal);
    return true;
  } finally { d.progress(null); removeQuietly(work); }
}

/** Refreshes `bin\` the way the official installer does. A running executable cannot be overwritten, but it can be renamed. */
export function refreshEntry(channel: ChannelId, version: string, env?: Env): void {
  const p = channelPaths(channel, env);
  const replace = (from: string, to: string) => {
    if (existsSync(to)) { if (!removeQuietly(`${to}.old`)) throw new Error(`${to}.old が使用中です`); renameSync(to, `${to}.old`); }
    try { copyFileSync(from, to); } catch (e) { if (!existsSync(to) && existsSync(`${to}.old`)) renameSync(`${to}.old`, to); throw e; }
  };
  mkdirSync(p.entryDir, { recursive: true });
  replace(p.exe(version), p.entryExe);
  const libexec = join(p.versionDir(version), 'libexec');
  if (existsSync(libexec)) {
    mkdirSync(join(p.root, 'libexec'), { recursive: true });
    for (const f of readdirSync(libexec)) replace(join(libexec, f), join(p.root, 'libexec', f));
  }
  writeFileSync(join(p.root, 'distribution'), 'irm-iex\r\n');
}

/** Versions on disk, newest first (also those installed by the official script). */
export function versionsOnDisk(channel: ChannelId, env?: Env): string[] {
  const p = channelPaths(channel, env);
  if (!existsSync(p.versions)) return [];
  return readdirSync(p.versions).filter((v) => isVersion(v) && existsSync(p.exe(v))).sort((a, b) => compareVersions(b, a));
}
/** Renaming fails while the version is running, so a version in use is never half deleted. */
export function removeVersion(channel: ChannelId, version: string, env?: Env): boolean {
  if (!isVersion(version)) return false;
  const p = channelPaths(channel, env); const dir = p.versionDir(version); if (!existsSync(dir)) return true;
  const trash = join(p.versions, `.paseo-${randomUUID()}`);
  try { renameSync(dir, trash); } catch { return false; }
  removeQuietly(trash); return true;
}
