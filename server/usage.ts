// Adds the estimated cost to a connection's events, from the token counts in Devin's session database.
// A conversation can hold gigabytes there, so its history is read once in small steps, and after that only what was added.
import { DatabaseSync } from 'node:sqlite';
import type { ProviderConnection, ProviderEvent, ProviderMetric, ProviderUsage } from '@getpaseo/plugin/server/provider';
import { aggregateSessionCostFromMessages, buildSessionMetrics, buildTurnMetrics, type DevinMessageUsageRow, type ModelPricingIndex, type SessionCostSnapshot } from './cost.ts';

const STEP = 250;        // messages per step of the history
const OVERLAP = 20;      // Devin may complete a message after adding it
const CAPABILITY = 'session.metrics';
const field = (name: string) => `json_extract(chat_message, '$.${name}')`;
const SELECT = `SELECT node_id AS node, ${field('metadata.request_id')} AS request, ${field('message_id')} AS message, ${field('metadata.generation_model')} AS model,
  ${field('metadata.metrics.input_tokens')} AS input, ${field('metadata.metrics.cache_creation_tokens')} AS written, ${field('metadata.metrics.cache_read_tokens')} AS cached, ${field('metadata.metrics.output_tokens')} AS output
  FROM message_nodes WHERE session_id = ? AND node_id > ? AND node_id <= ? AND CASE WHEN json_valid(chat_message) THEN ${field('role')} = 'assistant' ELSE 0 END ORDER BY node_id`;
type Raw = Record<'node' | 'request' | 'message' | 'model' | 'input' | 'written' | 'cached' | 'output', unknown>;
const count = (v: unknown) => (typeof v === 'number' && v > 0 ? v : 0);
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function openUsage(file: string, session: string) {
  const rows = new Map<string, { node: number; score: number; row: DevinMessageUsageRow }>();
  let base = -1; let tail = -1; let complete = false; let stopped = false; let model = '';
  const use = <T>(work: (db: DatabaseSync) => T): T => { const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 }); try { return work(db); } finally { db.close(); } };
  const last = (db: DatabaseSync) => { const { n } = db.prepare('SELECT max(node_id) AS n FROM message_nodes WHERE session_id = ?').get(session) as { n: unknown }; return typeof n === 'number' ? n : -1; };

  function read(db: DatabaseSync, from: number, to: number) {
    for (const r of db.prepare(SELECT).all(session, from, to) as Raw[]) {
      const row = { inputTokens: count(r.input), cacheCreationTokens: count(r.written), cacheReadTokens: count(r.cached), outputTokens: count(r.output) };
      const score = row.inputTokens + row.cacheCreationTokens + row.cacheReadTokens + row.outputTokens; if (!score) continue;
      const node = Number(r.node); const id = text(r.request) ?? text(r.message) ?? `node_${node}`; const have = rows.get(id);
      if (have && score < have.score) continue;                       // Devin stores the same reply more than once
      rows.set(id, { node: Math.min(node, have?.node ?? node), score, row: { id, modelUid: text(r.model) ?? model, ...row } });
    }
  }
  return {
    /** Fixes where the history ends. */
    begin() { use((db) => { model = text((db.prepare('SELECT model FROM sessions WHERE id = ?').get(session) as { model?: unknown } | undefined)?.model) ?? ''; base = tail = last(db); }); },
    /** Reads the history in steps, so that other conversations are not held up. */
    async history() {
      const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
      try { for (let at = -1; at < base; at += STEP) { if (stopped) return; read(db, at, Math.min(at + STEP, base)); await new Promise((r) => { setImmediate(r); }); } complete = true; } finally { db.close(); }
    },
    /** Reads what was added; returns the last message. */
    update(): number { use((db) => { const end = last(db); if (end > base) read(db, Math.max(base, tail - OVERLAP), end); tail = Math.max(tail, end); }); return tail; },
    after: (node: number) => [...rows.values()].filter((r) => r.node > node).map((r) => r.row),
    /** Null until the history was read: a partial sum would look like the total. */
    all: () => (complete ? [...rows.values()].map((r) => r.row) : null),
    stop() { stopped = true; },
  };
}

type Tracker = { usage: ReturnType<typeof openUsage> | null; turn: number | null; lastUsage?: ProviderUsage; shown?: string };
export type UsageOptions = { file: string; pricing: () => ModelPricingIndex; note?: (line: string) => void; onClosed?: (sessionId: string) => void };

export function withUsage(connection: ProviderConnection, supported: boolean, o: UsageOptions): ProviderConnection {
  const trackers = new Map<string, Tracker>(); const listeners = new Set<(e: ProviderEvent) => void>();
  const say = (e: ProviderEvent) => { for (const l of listeners) l(e); };
  const plus = (c: readonly string[]) => (supported && !c.includes(CAPABILITY) ? [...c, CAPABILITY] : c);
  // The cost is an extra: if Devin changes its database, the conversation goes on without it.
  const drop = (t: Tracker, e: unknown) => { t.usage?.stop(); t.usage = null; o.note?.(`費用を表示できません: ${String((e as Error)?.message ?? e).slice(0, 200)}`); };
  const attempt = <T>(t: Tracker | undefined, work: (u: NonNullable<Tracker['usage']>) => T): T | null => { if (!t?.usage) return null; try { return work(t.usage); } catch (e) { drop(t, e); return null; } };
  const sum = (rows: DevinMessageUsageRow[] | null): SessionCostSnapshot | null => (rows?.length ? aggregateSessionCostFromMessages(rows, o.pricing()) : null);

  function show(sessionId: string, t: Tracker, total: SessionCostSnapshot | null) {
    const metrics = supported && total ? buildSessionMetrics(total) : []; const key = JSON.stringify(metrics);
    if (!metrics.length || t.shown === key) return; t.shown = key; say({ type: 'session.metrics', sessionId, metrics });
  }
  const priced = (u: ProviderUsage, total: SessionCostSnapshot | null): ProviderUsage => (!u.totalCostUsd && total?.hasKnownPricing ? { ...u, totalCostUsd: total.totalCostUsd } : u);

  function handle(e: ProviderEvent) {
    if (e.type === 'session.opened') {
      const id = (e.persistence?.data as { sessionId?: unknown } | null | undefined)?.sessionId;
      const t: Tracker = { usage: typeof id === 'string' && supported ? openUsage(o.file, id) : null, turn: null }; trackers.get(e.sessionId)?.usage?.stop(); trackers.set(e.sessionId, t);
      say({ ...e, capabilities: plus(e.capabilities) });
      if (attempt(t, (u) => { u.begin(); return true; })) void t.usage!.history().then(() => show(e.sessionId, t, sum(attempt(t, (u) => u.all()))), (x) => drop(t, x));
      return;
    }
    if (e.type === 'session.closed') { trackers.get(e.sessionId)?.usage?.stop(); trackers.delete(e.sessionId); o.onClosed?.(e.sessionId); say(e); return; }
    if (e.type !== 'session.usage' && e.type !== 'session.turn') { say(e); return; }
    const t = trackers.get(e.sessionId); const end = attempt(t, (u) => u.update());
    if (!t || end === null) { say(e); return; }
    const total = sum(attempt(t, (u) => u.all()));
    if (e.type === 'session.usage') { t.lastUsage = e.usage; say({ ...e, usage: priced(e.usage, total) }); show(e.sessionId, t, total); return; }
    if (e.state === 'started') { t.turn = end; say(e); return; }
    const from = t.turn; t.turn = null; const turn = from === null ? null : sum(attempt(t, (u) => u.after(from)));
    if (e.state === 'completed' && turn) { const mine: ProviderMetric[] = buildTurnMetrics(turn) ?? []; const have = e.metrics ?? []; say({ ...e, metrics: [...have, ...mine.filter((m) => !have.some((h) => h.label === m.label))] }); } else say(e);
    if (t.lastUsage && total?.hasKnownPricing) say({ type: 'session.usage', sessionId: e.sessionId, turnId: e.turnId, usage: priced(t.lastUsage, total) });
    show(e.sessionId, t, total);
  }
  connection.onEvent(handle);
  return {
    version: connection.version, capabilities: plus(connection.capabilities), send: (input) => connection.send(input),
    onEvent(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    async close() { for (const t of trackers.values()) t.usage?.stop(); trackers.clear(); await connection.close(); },
  };
}
