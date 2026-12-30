import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProviderConnection, ProviderEvent, ProviderInput } from '@getpaseo/plugin/server/provider';
import { codemapTransformer, withCodemap } from '../server/codemap.ts';
import { connectRouted, pinnedChannel, type Target } from '../server/router.ts';
import { sweCheckTransformer, withSweCheck } from '../server/swe-check.ts';
import type { ChannelId } from '../shared/contract.ts';

function setup(exes: Record<ChannelId, string | null>, over: { connect?: (t: Target) => Promise<void> } = {}) {
  const x = { selected: 'stable' as ChannelId, exes, connects: [] as string[], sent: [] as [string, ProviderInput][], events: [] as ProviderEvent[], closed: [] as string[] };
  const connect = async (t: Target): Promise<ProviderConnection> => {
    x.connects.push(t.exe); await over.connect?.(t); const ls = new Set<(e: ProviderEvent) => void>(); const say = (e: ProviderEvent) => ls.forEach((l) => l(e));
    return {
      version: 1, capabilities: ['session.persistence'], onEvent: (l) => { ls.add(l); return () => ls.delete(l); }, close: async () => { x.closed.push(t.exe); },
      send: async (i) => {
        x.sent.push([t.exe, i]);
        if (i.type === 'session.open' && i.config.cwd === 'bad') return say({ type: 'request.failed', requestId: i.requestId, error: { message: 'no' } });
        if (i.type === 'session.open') { const data = i.persistence?.data as { sessionId: string } | undefined; say({ type: 'session.opened', requestId: i.requestId, sessionId: i.sessionId, capabilities: [], restoration: 'core', cwd: 'C:/', persistence: { version: 1, data: { sessionId: data?.sessionId ?? `n-${i.sessionId}` } } }); }
        if (i.type === 'session.close') say({ type: 'session.closed', sessionId: i.sessionId });
        if (i.type === 'sessions') say({ type: 'sessions', requestId: i.requestId, sessions: [{ persistence: { version: 1, data: { sessionId: 'old' } }, cwd: 'C:/' }] });
      },
    };
  };
  const start = async () => { const c = await connectRouted({ selected: () => x.selected, exe: (ch) => x.exes[ch], connect, notInstalled: 'NONE' }); c.onEvent((e) => x.events.push(e)); return c; };
  return { x, start };
}
const open = (sessionId: string, data?: Record<string, string>): ProviderInput => ({ type: 'session.open', requestId: `r-${sessionId}`, sessionId, config: { cwd: 'C:/' } as never, history: 'skip', ...(data ? { persistence: { version: 1, data } } : {}) });
const saved = (events: ProviderEvent[], id: string) => events.flatMap((e) => (e.type === 'session.opened' && e.sessionId === id ? [e.persistence!.data] : []))[0];

test('an update or a channel change applies to the next conversation, and running ones keep their CLI', async () => {
  const { x, start } = setup({ next: 'n1', stable: 's1' }); const c = await start();
  await c.send(open('a')); x.exes.stable = 's2'; await c.send(open('b')); x.selected = 'next'; await c.send(open('c'));
  await c.send({ type: 'session.interrupt', requestId: 'i', sessionId: 'a' });
  assert.deepEqual(x.sent.map(([exe]) => exe), ['s1', 's2', 'n1', 's1']); assert.deepEqual(x.connects, ['s1', 's2', 'n1']);
  await c.send({ type: 'session.close', requestId: 'z', sessionId: 'a' }); await assert.rejects(c.send({ type: 'session.interrupt', requestId: 'j', sessionId: 'a' }), /Unknown session/);
  await c.close(); assert.deepEqual(x.closed.sort(), ['n1', 's1', 's2']); await assert.rejects(c.send(open('d')));
});
test('a saved conversation goes back to the channel it was created with', async () => {
  const { x, start } = setup({ next: 'n1', stable: 's1' }); const c = await start();
  await c.send(open('a')); const data = saved(x.events, 'a') as Record<string, string>; assert.deepEqual(data, { sessionId: 'n-a', channel: 'stable' });
  x.selected = 'next'; x.exes.stable = 's2'; await c.send(open('a2', data));
  assert.equal(x.sent.at(-1)![0], 's2'); assert.deepEqual(saved(x.events, 'a2'), data);
  await c.send({ type: 'sessions', requestId: 'l' }); const list = x.events.at(-1); assert.ok(list?.type === 'sessions'); assert.equal(pinnedChannel(list.sessions[0]!.persistence), 'next');
  await c.send(open('old', { sessionId: 'x' })); assert.equal(x.sent.at(-1)![0], 'n1');          // saved without a channel
});
test('a conversation that fails to open leaves no route', async () => {
  const { start } = setup({ next: 'n1', stable: 's1' }); const c = await start(); const bad = open('a'); assert.ok(bad.type === 'session.open'); bad.config.cwd = 'bad';
  await c.send(bad); await assert.rejects(c.send({ type: 'session.interrupt', requestId: 'j', sessionId: 'a' }), /Unknown session/);
});
test('a missing channel is named, and does not block the conversations of the other one', async () => {
  const { x, start } = setup({ next: null, stable: 's1' }); x.selected = 'next'; const c = await start();
  await assert.rejects(c.send(open('a')), /NONE/); await c.send(open('b', { sessionId: 'x', channel: 'stable' }));
  await assert.rejects(c.send(open('c', { sessionId: 'x', channel: 'next' })), /NEXT/);
  await assert.rejects(setup({ next: null, stable: null }).start(), /NONE/);
});
test('a request canceled while its CLI starts is not sent, and a failed start is retried', async () => {
  let release = () => {}; let fail = true;
  const { x, start } = setup({ next: 'n1', stable: 's1' }, { connect: async (t) => { if (t.exe !== 'n1') return; if (fail) { fail = false; throw new Error('boom'); } await new Promise<void>((r) => { release = r; }); } });
  const c = await start(); x.selected = 'next'; await assert.rejects(c.send({ type: 'catalog', requestId: 'q0' }), /boom/);
  const pending = c.send({ type: 'catalog', requestId: 'q1' }); const cancel = c.send({ type: 'request.cancel', requestId: 'q1' }); release(); await Promise.all([pending, cancel]);
  assert.equal(x.sent.filter(([, i]) => i.type === 'catalog').length, 0);
});
test('a system prompt Devin cannot receive is warned about once', async () => {
  const { x, start } = setup({ next: 'n1', stable: 's1' }); const c = await start();
  const opened = async (id: string, data?: Record<string, string>) => { const i = open(id, data); assert.ok(i.type === 'session.open'); i.config.systemPrompt = 'Plan\nfirst.'; await c.send(i); };
  const say = (sessionId: string, text: string) => c.send({ type: 'session.prompt', sessionId, prompt: { clientMessageId: 'm', delivery: 'auto', input: { type: 'message', content: [{ type: 'text', text }] } } });
  const warned = () => x.events.flatMap((e) => (e.type === 'session.notice' ? [e.sessionId] : []));
  await opened('a'); await say('a', 'do it'); await say('a', 'again');
  await opened('b'); await say('b', '<system_prompt>\r\nPlan\r\nfirst.\r\n</system_prompt>\r\n\r\ndo it');
  await opened('c', { sessionId: 'x' }); await say('c', 'do it');
  await c.send(open('d')); await say('d', 'do it');
  assert.deepEqual(warned(), ['a']); assert.equal(x.sent.filter(([, i]) => i.type === 'session.prompt').length, 5);
});
test('SWE-check shows one model and refuses when Devin runs another', async () => {
  const at = (model: string) => ({ sessionId: 's', request: async () => null, config: { read: async () => ({ model }), set: async () => {} }, catalog: () => ({ models: [], modes: [] }), apply: async () => {} });
  const all = { models: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], modes: [{ id: 'ask', label: 'Ask' }], defaultModel: 'a' };
  const found = await sweCheckTransformer.discover!(all, at('swe-check')); assert.deepEqual(found.models.map((m) => m.id), ['swe-check']); assert.equal(found.defaultModel, 'swe-check'); assert.equal(found.modes.length, 1);
  await assert.rejects(async () => sweCheckTransformer.discover!(all, at('swe-2-high')), /swe-2-high/);
  const set = (value: string, actual: string) => sweCheckTransformer.configure!({ target: 'model', value }, at(actual));
  assert.equal(await set('swe-check', 'swe-check'), 'handled'); await assert.rejects(set('swe-check', 'swe-2-high'), /swe-2-high/); await assert.rejects(set('a', 'swe-check'), /SWE-check だけ/);
  assert.equal(await sweCheckTransformer.configure!({ target: 'mode', value: 'ask' }, at('swe-check')), 'pass');
  const i = withSweCheck(open('a')); assert.ok(i.type === 'session.open'); assert.equal(i.config.model, 'swe-check');
});
test('Codemap shows one entry and refuses when Devin runs its ordinary agent', async () => {
  const at = (settings: Record<string, string>) => ({ sessionId: 's', request: async () => null, config: { read: async () => settings, set: async () => {} }, catalog: () => ({ models: [], modes: [] }), apply: async () => {} });
  const none = { models: [], modes: [{ id: 'ask', label: 'Ask' }] }; const own = at({ mode: 'ask' }); const ordinary = at({ mode: 'ask', model: 'swe-2-high' });
  const found = await codemapTransformer.discover!(none, own); assert.deepEqual(found.models.map((m) => m.id), ['codemap']); assert.equal(found.defaultModel, 'codemap'); assert.equal(found.modes.length, 1);
  await assert.rejects(async () => codemapTransformer.discover!(none, ordinary), /通常のエージェント/);
  const set = (value: string, c: ReturnType<typeof at>) => codemapTransformer.configure!({ target: 'model', value }, c);
  assert.equal(await set('codemap', own), 'handled'); await assert.rejects(set('codemap', ordinary), /通常のエージェント/); await assert.rejects(set('a', own), /Codemap だけ/);
  assert.equal(await codemapTransformer.configure!({ target: 'mode', value: 'ask' }, own), 'pass');
  const i = withCodemap(open('a')); assert.ok(i.type === 'session.open'); assert.equal(i.config.model, 'codemap');
});
