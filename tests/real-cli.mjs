// Manual check with real stable releases: node tests/real-cli.mjs <old version>. Uses .artifacts only; the session database is a copy.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createManager } from '../server/manager.ts';
import { fetchRelease } from '../server/install.ts';
import { readMigrations } from '../server/database.ts';
import { channelPaths, databasePath } from '../server/paths.ts';
const old = process.argv[2]; const dir = resolve('.artifacts', `real-${old}`); mkdirSync(dir, { recursive: true });
const env = { ...process.env, PASEO_DEVIN_CLI_BASE: join(dir, 'local'), PASEO_DEVIN_CLI_STATE_DIR: join(dir, 'state'), DEVIN_SESSIONS_DIR: join(dir, 'sessions') };
const db = databasePath('stable', env); const source = join(process.env.APPDATA, 'devin', 'cli', 'sessions.db');
if (!existsSync(db)) { mkdirSync(dirname(db), { recursive: true }); copyFileSync(source, db); }
let pin = old; const p = channelPaths('stable', env);
const m = createManager({ env, note: (l) => console.log('   ', l), release: () => fetchRelease(p.manifestUrl.replace('current', pin ?? 'current')) });
const use = (v) => { try { return `ok ${execFileSync(p.exe(v), ['ls', '--format', 'json', '--process-model', 'in-process'], { env, cwd: dir, timeout: 40000, stdio: 'pipe' }).toString().trim().slice(0, 60)}`; } catch (e) { return `FAILED ${(e.stderr?.toString() || e.message).trim().slice(0, 260)}`; } };
const show = async (t) => { const s = await m.status(); console.log(`${t}: active=${s.active} previous=${JSON.stringify(s.previous)} skipped=${s.skipped} update=${s.updateAvailable} auth=${s.auth} last=${s.operation.lastResult} db=V${(await readMigrations(db)).at(-1)[0]}`); return s; };
m.setChannel('stable'); console.log('db start V' + (await readMigrations(db)).at(-1)[0]);
await m.install().done; console.log(`use ${old}:`, use(old)); await show('A installed old');
pin = null; await m.install().done; const s = await show('B updated'); console.log(`use ${s.active}:`, use(s.active)); await show('C after first use of new');
await m.rollback().done; const r = await show('D after rollback request'); console.log(`use ${old} on this db:`, use(old));
if (r.active === old) { await m.rollback().done; await show('E forward again'); }
