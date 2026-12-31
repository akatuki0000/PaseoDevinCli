// The process behind a conversation: release, revival, blocking and the stop veto, with a stand-in connection and probe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withLifecycle } from '../server/runtime/lifecycle.ts';
import { createRecords } from '../server/runtime/records.ts';
import { below, createProbe } from '../server/runtime/probe.ts';
import { autoRecertify } from '../server/dab/auto.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function rig(o: { idleMs?: number; dies?: boolean; diesAfter?: number } = {}) {
  const running = new Set<number>(); const sent: any[] = []; const got: any[] = []; let pid = 100; let commands = false; let listener: any;
  const fire = (e: any) => listener(e);
  const persistence = { version: 1, data: { sessionId: 'native-1' } };
  const inner: any = {
    version: 1, capabilities: [], onEvent: (l: any) => { listener = l; return () => {}; }, close: async () => {},
    send: async (i: any) => {
      sent.push(i);
      queueMicrotask(() => {
        if (i.type === 'session.open') { running.add(++pid); fire({ type: 'session.opened', requestId: i.requestId, sessionId: i.sessionId, capabilities: [], persistence }); fire({ type: 'session.ready', requestId: i.requestId, sessionId: i.sessionId }); }
        if (i.type === 'session.close') { if (o.diesAfter) setTimeout(() => running.clear(), o.diesAfter); else if (o.dies !== false) running.clear(); fire({ type: 'session.closed', sessionId: i.sessionId }); fire({ type: 'request.completed', requestId: i.requestId }); }
        if (i.type === 'session.prompt') { fire({ type: 'session.turn', sessionId: i.sessionId, turnId: 't', state: 'started' }); fire({ type: 'session.turn', sessionId: i.sessionId, turnId: 't', state: 'completed' }); }
      });
    },
  };
  const records = createRecords(join(mkdtempSync(join(tmpdir(), 'life-')), 'runtime.json'));
  const probe = { holders: async () => [...running].map((p) => ({ pid: p, born: 0 })), alive: (h: any) => running.has(h.pid), verify: async (hs: any[]) => hs.filter((h) => running.has(h.pid)), commandsSince: async () => commands };
  const make = () => { const c = withLifecycle(inner, { probe, records, idleMs: () => o.idleMs ?? 0, closeWaitMs: 200, openWaitMs: 200 }); c.onEvent((e) => got.push(e)); return c; };
  const open = (c: any, id = 'a', extra: any = {}) => c.send({ type: 'session.open', requestId: `o-${id}`, sessionId: id, history: 'skip', config: { cwd: '.', env: {}, mcpServers: {}, model: 'm1' }, ...extra });
  const prompt = (c: any, id = 'a') => c.send({ type: 'session.prompt', sessionId: id, prompt: { input: { type: 'message', content: [] } } });
  return { make, open, prompt, sent, got, running, records, persistence, fire, setCommands: (v: boolean) => { commands = v; }, types: (t: string) => sent.filter((i) => i.type === t) };
}

test('an idle conversation gives its process up, unnoticed, and gets it back with the next request and the latest choice of model', async () => {
  const r = rig({ idleMs: 60 }); const c = r.make(); await r.open(c); await wait(20);
  await c.send({ type: 'session.configure', requestId: 'cf', sessionId: 'a', changes: { model: 'm2' } } as any);
  await wait(400);
  assert.equal(r.running.size, 0); assert.equal(r.types('session.close').length, 1);
  assert.ok(!r.got.some((e) => e.type === 'session.closed'), 'the release is not reported');
  await r.prompt(c); await wait(20);
  const again = r.types('session.open')[1];
  assert.equal(again.config.model, 'm2'); assert.deepEqual(again.persistence, r.persistence); assert.equal(again.history, 'skip');
  assert.equal(r.types('session.prompt').length, 1); await c.close();
});

test('the process stays while a command runs below it, and Paseo is told not to stop it', async () => {
  const r = rig({ idleMs: 60 }); const c = r.make(); await r.open(c); r.setCommands(true); await r.prompt(c); await wait(300);
  assert.equal(r.running.size, 1);
  await c.send({ type: 'session.can_stop_runtime', requestId: 'q', sessionId: 'a' } as any);
  assert.equal(r.got.at(-1).canStop, false); assert.equal(r.types('session.can_stop_runtime').length, 0);
  r.setCommands(false); await wait(400); assert.equal(r.running.size, 0); await c.close();
});

test('release is off by default', async () => {
  const r = rig(); const c = r.make(); await r.open(c); await wait(200); assert.equal(r.running.size, 1); await c.close();
});

test('a close is answered after the process ended and leaves no record', async () => {
  const r = rig(); const c = r.make(); await r.open(c); await wait(20);
  await c.send({ type: 'session.close', requestId: 'cl', sessionId: 'a' }); await wait(20);
  assert.equal(r.records.get('native-1'), undefined);
  assert.deepEqual(r.got.filter((e) => e.type !== 'session.opened' && e.type !== 'session.ready').map((e) => e.type), ['session.closed', 'request.completed']);
});

test('a process that does not end blocks the conversation until it is gone', async () => {
  const r = rig({ dies: false }); const c = r.make(); await r.open(c); await wait(20);
  await c.send({ type: 'session.close', requestId: 'cl', sessionId: 'a' }); await wait(20);
  assert.equal(r.records.get('native-1')!.stuck, true);
  await r.open(c, 'b', { persistence: r.persistence }); await wait(20);
  assert.equal(r.got.at(-1).type, 'request.failed'); assert.match(r.got.at(-1).error.message, /終了していません/); assert.equal(r.types('session.open').length, 1);
  r.running.clear();
  await r.open(c, 'c', { persistence: r.persistence }); await wait(20);
  assert.equal(r.types('session.open').length, 2);
});

test('the process tree and the check that a log still belongs to a Devin process', async () => {
  const rows = [{ pid: 1, parent: 0, name: 'devin.exe', born: 1000 }, { pid: 2, parent: 1, name: 'cmd.exe', born: 20_000 }, { pid: 3, parent: 2, name: 'node.exe', born: 21_000 }, { pid: 4, parent: 1, name: 'old.exe', born: 10 },
    // an MCP server started with Devin, which starts a shell of its own much later
    { pid: 5, parent: 1, name: 'cmd.exe', born: 1500 }, { pid: 6, parent: 5, name: 'cmd.exe', born: 40_000 }];
  assert.deepEqual(below(rows, { pid: 1, born: 1000 }).map((p) => p.pid), [2, 5, 3, 6]);
  const probe = createProbe(() => [], async () => rows);
  assert.equal((await probe.verify([{ pid: 1, born: 1500 }, { pid: 2, born: 2000 }])).length, 1);
  assert.equal(await probe.commandsSince([{ pid: 1, born: 1000 }], 15_000), true);
  assert.equal(await probe.commandsSince([{ pid: 1, born: 1000 }], 25_000), false, 'what MCP servers start does not count');
});

test('automatic certification: only when allowed and due, once per situation and day', async () => {
  let enabled = false; let state = 'update_required'; let started = 0; let last = '';
  const d = { enabled: () => enabled, status: async () => ({ running: false, targets: [{ id: 'devin-dab', state }], cli: { exe: 'x' } }) as any, start: () => { started++; }, now: () => 0, last: { get: () => last, set: (k: string) => { last = k; } } };
  assert.equal(await autoRecertify(d), false);
  enabled = true; assert.equal(await autoRecertify(d), true); assert.equal(await autoRecertify(d), false);
  state = 'ok'; assert.equal(await autoRecertify(d), false); assert.equal(started, 1);
});

test('a close that is answered before the process ended is held back until it has', async () => {
  const r = rig({ diesAfter: 120 }); const c = r.make(); await r.open(c); await wait(20);
  const closing = c.send({ type: 'session.close', requestId: 'cl', sessionId: 'a' }); await wait(60);
  assert.equal(r.running.size, 1); assert.ok(!r.got.some((e) => e.type === 'session.closed'));
  await closing; assert.equal(r.running.size, 0); assert.ok(r.got.some((e) => e.type === 'session.closed')); assert.equal(r.records.get('native-1'), undefined);
});
