// Which live Devin processes hold a conversation, and whether they still run commands.
// Every devin.exe writes its own log (name: start time and process id) that names the sessions it loaded. Nothing is written.
import { execFile } from 'node:child_process';
import { open, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export type Holder = { pid: number; born: number };
export type Proc = { pid: number; parent: number; name: string; born: number };
export type Probe = {
  /** Live Devin processes whose log names the session. */
  holders(session: string): Promise<Holder[]>;
  alive(h: Holder): boolean;
  /** The holders that are still the same Devin process (a process id is used again). */
  verify(holders: Holder[]): Promise<Holder[]>;
  /** True when a shell started after `since` still runs below one of the holders. */
  commandsSince(holders: Holder[], since: number): Promise<boolean>;
};
const LOG = /^devin(?:-next)?_(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)_(\d+)\.log$/;
const SHELL = /^(bash|sh|zsh|pwsh|powershell|cmd)(\.exe)?$/i;
const HEAD = 512 * 1024;
// A log is named for the moment its process started.
const SAME_START_MS = 120_000;
// Devin starts its MCP servers with itself, many of them through cmd.exe. They and what they start are no commands.
const STARTUP_MS = 10_000;

export function logDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env['PASEO_DEVIN_CLI_LOG_DIRS']) return env['PASEO_DEVIN_CLI_LOG_DIRS'].split(';');
  const app = env['APPDATA']; return app ? ['cli-next', 'cli'].map((d) => join(app, 'devin', d, 'logs')) : [];
}
export function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
async function head(file: string): Promise<string> {
  const f = await open(file, 'r');
  try { const b = Buffer.alloc(HEAD); const { bytesRead } = await f.read(b, 0, HEAD, 0); return b.toString('utf8', 0, bytesRead); } finally { await f.close(); }
}
/** Every process of the machine, without command lines (they can hold secrets). */
export function windowsProcesses(): Promise<Proc[]> {
  const script = 'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate | Where-Object CreationDate | ForEach-Object {' +
    "'{0}|{1}|{2}|{3}' -f $_.ProcessId,$_.ParentProcessId,([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(),$_.Name}";
  return new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15_000, maxBuffer: 8 << 20, windowsHide: true }, (error, stdout) => {
    const rows = String(stdout).split(/\r?\n/).filter(Boolean).map((l) => { const [pid, parent, born, ...name] = l.split('|'); return { pid: Number(pid), parent: Number(parent), born: Number(born), name: name.join('|') }; });
    if (error || !rows.length) reject(new Error('プロセスの情報を取得できません')); else resolve(rows);
  }));
}
export function below(rows: Proc[], root: Holder): Proc[] {
  const out: Proc[] = []; const seen = new Set([root.pid]); const queue: Holder[] = [root];
  for (let p = queue.shift(); p; p = queue.shift())
    for (const c of rows) if (c.parent === p.pid && c.born >= p.born && !seen.has(c.pid)) { seen.add(c.pid); out.push(c); queue.push(c); }
  return out;
}
export function createProbe(dirs: () => string[] = logDirs, processes: () => Promise<Proc[]> = windowsProcesses): Probe {
  const verified = async (found: Holder[]) => {
    if (!found.length) return [];
    const rows = await processes();
    return found.flatMap((h) => { const p = rows.find((r) => r.pid === h.pid); return p && /^devin/i.test(p.name) && Math.abs(p.born - h.born) <= SAME_START_MS ? [{ pid: p.pid, born: p.born }] : []; });
  };
  return {
    async holders(session) {
      const own = new RegExp('for session ' + session.replace(/[^\w-]/g, '') + '(?![\\w-])'); const found: Holder[] = [];
      for (const dir of dirs()) for (const name of await readdir(dir).catch(() => [] as string[])) {
        const m = LOG.exec(name); if (!m || !pidAlive(Number(m[7]))) continue;
        if (own.test(await head(join(dir, name)).catch(() => ''))) found.push({ pid: Number(m[7]), born: new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!).getTime() });
      }
      return verified(found);
    },
    alive: (h) => pidAlive(h.pid),
    verify: verified,
    async commandsSince(holders, since) {
      const rows = await processes();
      return holders.some((h) => {
        const later = rows.filter((p) => p.parent === h.pid && p.born > h.born + STARTUP_MS);
        return later.some((c) => [c, ...below(rows, c)].some((p) => SHELL.test(p.name) && p.born >= since));
      });
    },
  };
}
