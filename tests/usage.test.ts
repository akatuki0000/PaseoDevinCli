import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { ProviderConnection, ProviderEvent } from '@getpaseo/plugin/server/provider';
import { createCatalog } from '../server/catalog.ts';
import { buildPricingIndex } from '../server/cost.ts';
import { withUsage } from '../server/usage.ts';

const PRICES = { families: [{ family_uid: 'm', family_label: 'M', variants: [{ model_uid: 'm', label: 'M', cost_summary: '$1 / 1M Input · $0.1 / 1M Cached input · $10 / 1M Output' }] }] };
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'devin-usage-')); const file = join(dir, 'sessions.db'); const db = new DatabaseSync(file);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT); CREATE TABLE message_nodes (session_id TEXT, node_id INTEGER, chat_message TEXT, UNIQUE(session_id, node_id)); INSERT INTO sessions VALUES ('s','m')");
  let node = 0; const raw = (s: string) => db.prepare('INSERT INTO message_nodes VALUES (?,?,?)').run('s', node++, s);
  const reply = (request: string, input: number, output: number, cached = 0) => raw(JSON.stringify({ role: 'assistant', metadata: { request_id: request, metrics: { input_tokens: input, output_tokens: output, cache_read_tokens: cached, cache_creation_tokens: null } } }));
  let emit: (e: ProviderEvent) => void = () => {}; const events: ProviderEvent[] = []; const notes: string[] = [];
  const inner: ProviderConnection = { version: 1, capabilities: [], send: async () => {}, close: async () => {}, onEvent: (l) => { emit = l; return () => {}; } };
  const c = withUsage(inner, true, { file, pricing: () => buildPricingIndex(PRICES), note: (l) => notes.push(l) }); c.onEvent((e) => events.push(e));
  const open = async () => { emit({ type: 'session.opened', sessionId: 'p', capabilities: [], restoration: 'core', cwd: '', persistence: { version: 1, data: { sessionId: 's' } } }); await new Promise((r) => setTimeout(r, 60)); };
  const turn = (state: 'started' | 'completed') => emit({ type: 'session.turn', sessionId: 'p', turnId: 't', state } as ProviderEvent);
  const cost = (type: 'session.metrics' | 'session.turn') => { const e = events.findLast((x) => x.type === type); return e && 'metrics' in e ? e.metrics?.[0]?.value : undefined; };
  return { c, db, raw, reply, open, turn, cost, events, notes, emit: (e: ProviderEvent) => emit(e) };
}
test('adds the history once, then each turn, and counts a repeated reply once', async (t) => {
  const x = setup(t); x.raw('not json'); x.raw(JSON.stringify({ role: 'user' }));
  for (let i = 0; i < 600; i++) x.reply(`h${i}`, 0, 1000);                              // 600 x $0.01, more than two steps
  await x.open(); assert.ok(x.c.capabilities.includes('session.metrics')); assert.equal(x.cost('session.metrics'), '$6.00');
  x.turn('started'); x.reply('a', 500_000, 0, 1_000_000); x.reply('a', 1_000_000, 0, 1_000_000); x.reply('a', 1_000_000, 0, 1_000_000); x.turn('completed');
  assert.equal(x.cost('session.turn'), '$1.10'); assert.equal(x.cost('session.metrics'), '$7.10');
  x.turn('started'); x.turn('completed'); assert.equal(x.cost('session.turn'), undefined);
});
test('a reply that is completed later is corrected, and the usage event carries the total', async (t) => {
  const x = setup(t); await x.open(); x.turn('started'); x.reply('a', 0, 1000); const usage = () => x.emit({ type: 'session.usage', sessionId: 'p', usage: { inputTokens: 1 } });
  usage(); x.db.exec("UPDATE message_nodes SET chat_message = replace(chat_message, '\"output_tokens\":1000', '\"output_tokens\":100000')"); x.reply('b', 0, 0); usage();
  const e = x.events.findLast((v) => v.type === 'session.usage'); assert.ok(e?.type === 'session.usage'); assert.equal(e.usage.totalCostUsd, 1);
});
test('an unknown database leaves the conversation as it is', async (t) => {
  const x = setup(t); x.db.exec('DROP TABLE message_nodes'); await x.open(); x.turn('started'); x.turn('completed');
  assert.deepEqual(x.events.map((e) => e.type), ['session.opened', 'session.turn', 'session.turn']); assert.equal(x.notes.length, 1);
});
test('the model list gains prices when they arrive after a conversation opened', async () => {
  let give = (_: typeof PRICES) => {}; const c = createCatalog(() => new Promise((r) => { give = r; }));
  const loading = c.load(); assert.equal(c.seen([{ id: 'm', label: 'M' }]).singleById.get('m')?.standardCostSummary, undefined);
  give(PRICES); await loading; assert.match(c.index().singleById.get('m')?.standardCostSummary ?? '', /\$1/); assert.equal((await c.ui()).models.length, 1);
});
