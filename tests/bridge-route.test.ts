// Which conversations run behind the Devin ACP Bridge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBridge } from '../server/dab/route.ts';
import { connectRouted, type Target } from '../server/router.ts';

test('no setup, no bridge', () => { assert.equal(readBridge(mkdtempSync(join(tmpdir(), 'route-')), {}), null); });

test('the setup names the pinned CLI and its channel', () => {
  const dir = mkdtempSync(join(tmpdir(), 'route-'));
  writeFileSync(join(dir, 'dab.json'), JSON.stringify({ agent: { exe: 'C:\\x\\devin\\cli-next\\_versions\\1.2\\bin\\devin.exe', sha256: 'abc' } }));
  const b = readBridge(dir, {})!;
  assert.equal(b.channel, 'next'); assert.equal(b.sha, 'abc'); assert.equal(b.revert, false);
});

test('a routed conversation gets its own connection and no warning; others keep the plain CLI', async () => {
  const opened: Target[] = []; const events: any[] = [];
  const fake = () => { const ls: any[] = []; return { version: 1, capabilities: [], onEvent: (l: any) => { ls.push(l); return () => {}; }, send: async () => {}, close: async () => {} } as any; };
  const c = await connectRouted({
    selected: () => 'next', exe: () => 'plain', notInstalled: 'none', connect: async (t) => { opened.push(t); return fake(); },
    route: (config) => (config?.systemPrompt ? { channel: 'next', exe: 'pinned', bridge: 'dab.json' } : null),
  });
  c.onEvent((e) => events.push(e));
  const open = (id: string, systemPrompt?: string) => c.send({ type: 'session.open', requestId: id, sessionId: id, history: 'skip', config: { cwd: '.', env: {}, mcpServers: {}, systemPrompt } } as any);
  const prompt = (id: string) => c.send({ type: 'session.prompt', sessionId: id, prompt: { input: { type: 'message', content: [{ type: 'text', text: 'hi' }] } } } as any);
  await open('a', 'ROLE'); await open('b'); await prompt('a'); await prompt('b');
  assert.deepEqual(opened.map((t) => [t.exe, t.bridge]), [['plain', undefined], ['pinned', 'dab.json']]);
  assert.equal(events.filter((e) => e.type === 'session.notice').length, 0);
});

test('behind the bridge a copy of the instructions in the message is taken out; without the bridge it stays', async () => {
  const sent: any[] = [];
  const c = await connectRouted({
    selected: () => 'next', exe: () => 'plain', notInstalled: 'none',
    connect: async () => ({ version: 1, capabilities: [], onEvent: () => () => {}, send: async (i: any) => { sent.push(i); }, close: async () => {} }) as any,
    route: (config) => (config?.model === 'bridged' ? { channel: 'next', exe: 'pinned', bridge: 'dab.json' } : null),
  });
  const block = `<system_prompt note="Paseo agent profile 'x' instructions, attached by the user's client.">\nROLE\n</system_prompt>`;
  for (const id of ['bridged', 'plain']) {
    await c.send({ type: 'session.open', requestId: id, sessionId: id, history: 'skip', config: { cwd: '.', env: {}, mcpServers: {}, model: id, systemPrompt: 'ROLE' } } as any);
    await c.send({ type: 'session.prompt', sessionId: id, prompt: { input: { type: 'message', content: [{ type: 'text', text: `${block}\n\ntask` }] } } } as any);
  }
  const texts = sent.filter((i) => i.type === 'session.prompt').map((i) => i.prompt.input.content[0].text);
  assert.deepEqual(texts, ['task', `${block}\n\ntask`]);
});
