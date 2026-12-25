import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { parseAuth } from '../server/auth.ts';
import { compare, readMigrations } from '../server/database.ts';
import { moveWhenFree, parseManifest } from '../server/install.ts';
import { createManager, type ManagerDeps } from '../server/manager.ts';
import { channelPaths, cliEnv, compareVersions, databasePath, isVersion } from '../server/paths.ts';
import { readState, updateState, type Migration } from '../server/state.ts';

const migrations = (n: number): Migration[] => Array.from({ length: n }, (_, i) => [i + 1, `sum${i + 1}`]);
const KNOWN: Record<string, number> = { '1.0.0': 2, '1.1.0': 2, '2.0.0': 3, '3.0.0': 3 };

function setup(t: TestContext, over: ManagerDeps = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'devin-cli-test-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PASEO_DEVIN_CLI_BASE: join(dir, 'local'), PASEO_DEVIN_CLI_STATE_DIR: join(dir, 'state'), DEVIN_SESSIONS_DIR: join(dir, 'sessions'), DAB_STATE_DIR: join(dir, 'dab') };
  const remote = { version: '1.0.0', sha: null as string | null, body: 'zip' };
  const m = createManager({
    env,
    release: async () => ({ version: remote.version, url: 'https://static.devin.ai/x.zip', sha256: remote.sha ?? createHash('sha256').update(remote.body).digest('hex') }),
    probe: async (exe) => migrations(KNOWN[readFileSync(exe, 'utf8')]!), auth: async () => 'logged_in',
    install: {
      get: async () => new Response(remote.body), verify: async () => {}, version: async (exe) => readFileSync(exe, 'utf8'),
      unpack: async (_zip, out) => { mkdirSync(join(out, 'bin')); writeFileSync(join(out, 'bin', 'devin.exe'), remote.version); },
    }, ...over,
  });
  const p = channelPaths('next', env);
  const database = (n: number) => {
    const file = databasePath('next', env); mkdirSync(dirname(file), { recursive: true }); rmSync(file, { force: true });
    const db = new DatabaseSync(file); db.exec('CREATE TABLE refinery_schema_history(version int4 PRIMARY KEY, name TEXT, applied_on TEXT, checksum TEXT)');
    for (const [v, sum] of migrations(n)) db.prepare('INSERT INTO refinery_schema_history VALUES (?, ?, ?, ?)').run(v, 'm', '', sum); db.close();
  };
  const install = async (v: string) => { remote.version = v; await m.install().done; return m.status(); };
  return { env, m, p, remote, database, install };
}

test('installs into the official layout, updates, and keeps the version before', async (t) => {
  const x = setup(t); x.database(2);
  let s = await x.m.status(); assert.equal(s.active, null); assert.equal(s.updateAvailable, true);
  s = await x.install('1.0.0'); assert.equal(s.operation.lastResult, 'ok'); assert.equal(s.active, '1.0.0'); assert.equal(s.previous, null);
  s = await x.install('1.1.0'); assert.equal(s.active, '1.1.0'); assert.equal(s.previous?.version, '1.0.0'); assert.equal(s.previous?.rollback.state, 'ok');
  assert.equal(readFileSync(x.p.entryExe, 'utf8'), '1.1.0'); assert.equal(x.m.activeExe(), x.p.exe('1.1.0'));
  assert.equal(readState(x.env).channels.next.exe, x.p.exe('1.1.0'));
  s = await x.install('2.0.0'); assert.deepEqual(readdirSync(x.p.versions).sort(), ['1.1.0', '2.0.0']);   // 1.0.0 was removed
});
test('a version pinned by Devin ACP Bridge is kept until it moves on', async (t) => {
  const x = setup(t); x.database(2); await x.install('1.0.0'); const file = join(x.env.DAB_STATE_DIR, 'review', 'dab.json'); mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ agent: { exe: x.p.exe('1.0.0').replace(/\\/g, '/') } }));
  await x.install('1.1.0'); let s = await x.install('2.0.0'); assert.ok(existsSync(x.p.exe('1.0.0'))); assert.match(s.operation.log.join(), /1\.0\.0 は Devin ACP Bridge/);
  writeFileSync(file, '{'); await x.install('3.0.0'); assert.ok(existsSync(x.p.exe('1.0.0'))); assert.ok(existsSync(x.p.exe('1.1.0')));
});
test('rollback follows the state of the session database', async (t) => {
  const x = setup(t); x.database(2); await x.install('1.1.0');
  let s = await x.install('2.0.0'); assert.match(s.operation.log.join('\n'), /V3.*戻せません/);
  assert.equal(s.previous?.rollback.state, 'ok');                     // 2.0.0 has not changed the database yet
  x.database(3);                                                      // now it has
  s = await x.m.status(); assert.equal(s.previous?.rollback.state, 'blocked'); assert.match(s.previous!.rollback.detail, /V3/);
  await x.m.rollback().done; s = await x.m.status(); assert.equal(s.operation.lastResult, 'failed'); assert.equal(s.active, '2.0.0');
  s = await x.install('3.0.0'); await x.m.rollback().done;            // same format: allowed
  s = await x.m.status(); assert.equal(s.active, '2.0.0'); assert.equal(s.previous?.version, '3.0.0');
  assert.equal(s.skipped, '3.0.0'); assert.equal(s.updateAvailable, false);
  await x.m.rollback().done; s = await x.m.status(); assert.equal(s.active, '3.0.0'); assert.equal(s.skipped, null);
});
test('an unreadable database or a failed probe disables rollback', async (t) => {
  const x = setup(t); x.database(2); await x.install('1.0.0'); await x.install('1.1.0');
  writeFileSync(databasePath('next', x.env), 'not a database'.repeat(100));
  const s = await x.m.status(); assert.equal(s.previous?.rollback.state, 'unknown');
  await x.m.rollback().done; assert.equal((await x.m.status()).active, '1.1.0');
});
test('a wrong hash, signature or version leaves everything as it was', async (t) => {
  for (const [name, change] of Object.entries({
    hash: (x: ReturnType<typeof setup>) => { x.remote.sha = 'a'.repeat(64); }, version: () => {}, signature: () => {},
  })) await t.test(name, async (t) => {
    let bad = false;
    const x = setup(t); x.database(2); await x.install('1.0.0'); change(x); bad = name !== 'hash';
    if (bad) {
      const broken = createManager({ env: x.env, release: async () => ({ version: '1.1.0', url: 'https://static.devin.ai/x.zip', sha256: createHash('sha256').update('zip').digest('hex') }),
        probe: async () => migrations(2), auth: async () => 'logged_in', install: { get: async () => new Response('zip'),
          verify: async () => { if (name === 'signature') throw new Error('署名を確認できません'); }, version: async () => '9.9.9',
          unpack: async (_z, out) => { mkdirSync(join(out, 'bin')); writeFileSync(join(out, 'bin', 'devin.exe'), 'x'); } } });
      await broken.install().done; assert.equal((await broken.status()).operation.lastResult, 'failed');
    } else { const s = await x.install('1.1.0'); assert.equal(s.operation.lastResult, 'failed'); }
    assert.equal(x.m.activeExe(), x.p.exe('1.0.0')); assert.deepEqual(readdirSync(x.p.versions), ['1.0.0']);
  });
});
test('a version that cannot open the database is not switched to', async (t) => {
  const x = setup(t); x.database(2); await x.install('1.0.0'); x.database(3);
  const s = await x.install('1.1.0'); assert.equal(s.operation.lastResult, 'failed'); assert.equal(s.active, '1.0.0');
});
test('one operation at a time, and it can be cancelled', async (t) => {
  const x = setup(t, { install: { get: (_u, { signal }) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(signal.reason))) } });
  const first = x.m.install(); assert.equal(x.m.install().started, false); assert.throws(() => x.m.setChannel('stable'));
  while (!(await x.m.status()).operation.log.some((l) => /ダウンロード/.test(l))) await new Promise((r) => setTimeout(r, 5));
  x.m.cancel(); await first.done; const s = await x.m.status(); assert.equal(s.operation.lastResult, 'failed'); assert.match(s.operation.log.at(-1)!, /中止/);
  assert.deepEqual(readdirSync(x.p.versions), []);
});
test('adopts a version placed by the official installer and never removes it', async (t) => {
  const x = setup(t); x.database(2); mkdirSync(dirname(x.p.exe('1.0.0')), { recursive: true }); writeFileSync(x.p.exe('1.0.0'), '1.0.0');
  assert.equal(x.m.activeExe(), x.p.exe('1.0.0')); await x.install('2.0.0'); await x.install('3.0.0'); assert.ok(existsSync(x.p.exe('1.0.0')));
});
test('channels are separate and the choice is stored', (t) => {
  const x = setup(t); x.m.setChannel('stable'); assert.equal(readState(x.env).channel, 'stable'); assert.equal(x.m.activeExe(), null);
  assert.match(channelPaths('stable', x.env).root, /devin[\\/]cli$/); assert.match(x.p.entryExe, /cli-next[\\/]bin[\\/]devin-next\.exe$/);
  updateState((s) => { s.channel = 'next'; }, x.env); assert.equal(readState(x.env).channel, 'next');
});
test('manifest, versions, login state and environment', () => {
  const ok = { version: '3000.18.2', platforms: { 'x86_64-pc-windows': { url: 'https://static.devin.ai/a.zip', sha256: 'A'.repeat(64) } } };
  assert.equal(parseManifest(ok, 'x64').sha256, 'a'.repeat(64)); assert.throws(() => parseManifest(ok, 'arm64'));
  assert.throws(() => parseManifest({ ...ok, version: '..\\..\\x' }, 'x64'));
  assert.throws(() => parseManifest({ version: '1.0', platforms: { 'x86_64-pc-windows': { url: 'https://example.com/a.zip', sha256: 'a'.repeat(64) } } }, 'x64'));
  assert.ok(compareVersions('3000.18.1002', '3000.18.2') > 0); assert.ok(compareVersions('1.9', '1.10') < 0); assert.equal(isVersion('1'), false);
  assert.equal(parseAuth('Not logged in.'), 'logged_out'); assert.equal(parseAuth('Logged in (via Devin).'), 'logged_in'); assert.equal(parseAuth('?'), 'unknown');
  assert.equal('WINDSURF_EXT_HOST_PID' in cliEnv({ WINDSURF_EXT_HOST_PID: '1' }), false);
  assert.equal(compare([[1, 'other']], migrations(2)).state, 'blocked'); assert.equal(compare(null, []).state, 'ok');
});
test('no database yet', async () => { assert.equal(await readMigrations(join(tmpdir(), 'does-not-exist.db')), null); });
test('waits while Windows still holds the unpacked program', async () => {
  let calls = 0; const signal = new AbortController().signal; const held = Object.assign(new Error('held'), { code: 'EPERM' });
  await moveWhenFree('a', 'b', signal, 5000, () => { if (++calls < 3) throw held; }); assert.equal(calls, 3);
  await assert.rejects(moveWhenFree('a', 'b', signal, 0, () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); }), /gone/);
});
