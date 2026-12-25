import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { cliEnv, type Env } from './paths.ts';
import type { CliStatus } from '../shared/contract.ts';

/** Only whether there is a login: the output also holds personal data, which stays here. */
export const parseAuth = (out: string): CliStatus['auth'] => (/not logged in/i.test(out) ? 'logged_out' : /\blogged in\b/i.test(out) ? 'logged_in' : 'unknown');
export const authStatus = (exe: string, env: Env = process.env) => new Promise<CliStatus['auth']>((ok) => {
  execFile(exe, ['auth', 'status', '--process-model', 'in-process'], { env: cliEnv(env), windowsHide: true, timeout: 20_000 }, (_e, out, err) => ok(parseAuth(`${out}\n${err}`)));
});
/** The CLI opens the browser itself. The URL is passed on in case it cannot; nothing else of the output is shown. */
export const login = (exe: string, signal: AbortSignal, onUrl: (url: string) => void, env: Env = process.env) => new Promise<void>((ok, no) => {
  const child = spawn(exe, ['auth', 'login', '--process-model', 'in-process'], { env: cliEnv(env), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
  for (const s of [child.stdout, child.stderr]) createInterface({ input: s }).on('line', (l) => { const u = /https:\/\/[^\s\x1b"'<>]+/.exec(l)?.[0]; if (u) onUrl(u); });
  child.on('error', no); child.on('close', (code) => (code === 0 ? ok() : no(new Error(`ログインが完了しませんでした(終了コード ${code})`))));
});
