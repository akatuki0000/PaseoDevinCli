// The process behind a conversation:
// - a close is reported once the process is really gone, and one that stays blocks the conversation from being opened again;
// - an idle conversation can give its process up and get it back with the next request (off unless the user turns it on);
// - Paseo is told not to stop a conversation while a command still runs below it.
import type { ProviderConnection, ProviderEvent, ProviderInput, ProviderPersistence, ProviderRegistration } from '@getpaseo/plugin/server/provider';
import { leftBehind, type Records } from './records.ts';
import type { Holder, Probe } from './probe.ts';

type Open = Extract<ProviderInput, { type: 'session.open' }>;
export type LifecycleDeps = {
  probe: Probe; records: Records;
  /** Minutes without work before the process is given up; 0 keeps it. */
  idleMs: () => number;
  /** How long a close waits for the process, and an open for one that was left behind. */
  closeWaitMs?: number; openWaitMs?: number;
  log?: (line: string) => void;
};
type S = {
  open: Open; persistence?: ProviderPersistence; released: boolean; turn: boolean; asks: Set<string>; subs: boolean;
  promptedAt: number | null; holders: Holder[]; timer?: ReturnType<typeof setTimeout>; chain: Promise<void>;
};
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const nativeOf = (p?: ProviderPersistence): string | null => { const d = p?.data as { sessionId?: unknown; nativeSessionId?: unknown } | undefined; const id = d?.sessionId ?? d?.nativeSessionId; return typeof id === 'string' ? id : null; };
const STUCK = (pids: number[]) => `この会話の前の Devin プロセスが終了していません (PID ${pids.join(', ')})。二重に書き込まないよう、開くのを止めました。プロセスが終了してから開き直してください`;

export function withLifecycle(inner: ProviderConnection, d: LifecycleDeps): ProviderConnection {
  const closeWait = d.closeWaitMs ?? 2500; const openWait = d.openWaitMs ?? 10_000;
  const log = d.log ?? (() => {});
  const sessions = new Map<string, S>();
  const listeners = new Set<(e: ProviderEvent) => void>();
  const internals = new Map<string, (e: ProviderEvent) => void>();        // answers to requests made here
  const holding = new Map<string, ProviderEvent[]>();                     // close answers held until the process is gone
  const closing = new Map<string, string>();                              // close request -> session
  let serial = 0;
  const emit = (e: ProviderEvent) => { for (const l of listeners) l(e); };

  const living = async (holders: Holder[], ms: number) => {
    const until = Date.now() + ms; let left = holders.filter(d.probe.alive);
    while (left.length && Date.now() < until) { await sleep(100); left = left.filter(d.probe.alive); }
    return left;
  };
  /** Note the processes of an open conversation. A failure to see them changes nothing. */
  async function note(s: S) {
    const native = nativeOf(s.persistence); if (!native || s.released) return;
    if (s.holders.length && s.holders.every(d.probe.alive) && d.records.get(native)?.owner === process.pid) return;
    try {
      const holders = await d.probe.holders(native); if (!holders.length) return;
      s.holders = holders; d.records.set(native, { owner: process.pid, stuck: false, holders });
    } catch (e) { log(`process of ${native} not seen: ${(e as Error).message}`); }
  }
  /** After a close: forget the processes, or mark the conversation as stuck. */
  async function settle(s: S) {
    const native = nativeOf(s.persistence); if (!native || !s.holders.length) return;
    const left = await living(s.holders, closeWait);
    d.records.set(native, left.length ? { owner: process.pid, stuck: true, holders: left } : null);
    if (left.length) log(`${native}: process ${left.map((h) => h.pid).join(', ')} did not end`);
  }
  /** Before an open: null when nothing left behind still holds the conversation. */
  async function blocked(p: ProviderPersistence | undefined): Promise<string | null> {
    const native = nativeOf(p); if (!native) return null;
    const held = d.records.get(native); if (!held || !leftBehind(held)) return null;
    if ((await living(held.holders, openWait)).length) {
      const same = await d.probe.verify(held.holders.filter(d.probe.alive)).catch(() => held.holders.filter(d.probe.alive));
      if (same.length) return STUCK(same.map((h) => h.pid));
    }
    d.records.set(native, null); return null;
  }

  function arm(id: string, s: S) {
    clearTimeout(s.timer); const ms = d.idleMs(); if (ms <= 0 || s.released) return;
    s.timer = setTimeout(() => { s.chain = s.chain.then(() => release(id, s)).catch((e) => log(String((e as Error).message))); }, ms);
    s.timer.unref?.();
  }
  /** True while something would be lost with the process. */
  const working = async (s: S) => s.turn || s.asks.size > 0 || s.subs || (s.promptedAt !== null && await d.probe.commandsSince(s.holders, s.promptedAt));
  async function release(id: string, s: S) {
    if (sessions.get(id) !== s || s.released || d.idleMs() <= 0 || !nativeOf(s.persistence)) return;
    await note(s);
    // Without seeing the process there is no telling what runs below it: keep it.
    if (!s.holders.length || await working(s)) return arm(id, s);
    s.released = true;
    try { await internal({ type: 'session.close', requestId: `life-c${++serial}`, sessionId: id }, 'request.completed'); }
    catch (e) { s.released = false; throw e; }
    await settle(s); s.holders = []; log(`${nativeOf(s.persistence)}: released while idle`);
  }
  function internal(input: ProviderInput & { requestId: string }, until: ProviderEvent['type']) {
    return new Promise<void>((resolve, reject) => {
      const done = (error?: string) => { clearTimeout(t); internals.delete(input.requestId); if (error) reject(new Error(error)); else resolve(); };
      const t = setTimeout(() => done(`Devin did not answer ${input.type}`), 60_000); t.unref?.();
      internals.set(input.requestId, (e) => { if (e.type === 'request.failed') done(e.error.message); else if (e.type === until) done(); });
      inner.send(input).catch((e) => done(String((e as Error).message)));
    });
  }
  async function revive(s: S) {
    if (!s.released) return;
    const why = await blocked(s.persistence); if (why) throw new Error(why);
    await internal({ ...s.open, requestId: `life-o${++serial}`, persistence: s.persistence!, history: 'skip' }, 'session.ready');
    s.released = false; s.promptedAt = null; void note(s);
  }

  const off = inner.onEvent((e) => {
    const requestId = 'requestId' in e ? e.requestId : undefined;
    if (requestId !== undefined && internals.has(requestId)) return internals.get(requestId)!(e);
    const id = 'sessionId' in e ? (e as { sessionId: string }).sessionId : undefined;
    const s = id ? sessions.get(id) : undefined;
    if (e.type === 'session.closed' && s?.released) return;                  // the release is not Paseo's business
    const closed = requestId !== undefined ? closing.get(requestId) : e.type === 'session.closed' ? id : undefined;
    const held = closed ? holding.get(closed) : undefined;
    if (held) { held.push(e); return; }
    if (s && (e.type === 'session.opened' || e.type === 'session.persistence') && e.persistence) s.persistence = e.persistence;
    if (e.type === 'session.opened') {
      if (e.parentSessionId) { const parent = sessions.get(e.parentSessionId); if (parent) parent.subs = true; }
      e = { ...e, capabilities: [...new Set([...e.capabilities, 'session.can_stop_runtime'])] };
    }
    if (s && e.type === 'session.turn') { s.turn = e.state === 'started'; if (s.turn) clearTimeout(s.timer); else { void note(s); arm(id!, s); } }
    if (s && e.type === 'session.permission') { s.asks.add(e.request.id); clearTimeout(s.timer); }
    if (s && e.type === 'session.permission_resolved') { s.asks.delete(e.permissionId); arm(id!, s); }
    if (s && e.type === 'session.ready') { void note(s); arm(id!, s); }
    if (e.type === 'session.closed' && s) { clearTimeout(s.timer); sessions.delete(id!); void settle(s); }
    if (e.type === 'request.failed' && requestId !== undefined) for (const [k, v] of sessions) if (v.open.requestId === requestId) { clearTimeout(v.timer); sessions.delete(k); }
    emit(e);
  });

  async function close(input: Extract<ProviderInput, { type: 'session.close' }>, s: S) {
    clearTimeout(s.timer); await s.chain;
    if (s.released) { sessions.delete(input.sessionId); emit({ type: 'session.closed', sessionId: input.sessionId }); return emit({ type: 'request.completed', requestId: input.requestId }); }
    await note(s);
    const answers: ProviderEvent[] = []; holding.set(input.sessionId, answers); closing.set(input.requestId, input.sessionId);
    const done = () => answers.some((e) => e.type === 'request.completed' || e.type === 'request.failed');
    try {
      await inner.send(input);
      for (let i = 0; i < 600 && !done(); i++) await sleep(50);
      await settle(s);
    } finally {
      holding.delete(input.sessionId); closing.delete(input.requestId); sessions.delete(input.sessionId);
      for (const e of answers) emit(e);
    }
  }

  async function send(input: ProviderInput): Promise<void> {
    if (input.type === 'session.can_stop_runtime') {
      const s = sessions.get(input.sessionId); let canStop = true;
      if (s && !s.released) { await note(s); canStop = !(await working(s).catch(() => false)); }
      return emit({ type: 'session.can_stop_runtime', requestId: input.requestId, sessionId: input.sessionId, canStop });
    }
    if (input.type === 'session.open') {
      const why = await blocked(input.persistence);
      if (why) return emit({ type: 'request.failed', requestId: input.requestId, error: { message: why } });
      sessions.set(input.sessionId, { open: input, persistence: input.persistence, released: false, turn: false, asks: new Set(), subs: false, promptedAt: null, holders: [], chain: Promise.resolve() });
      return inner.send(input);
    }
    const s = 'sessionId' in input ? sessions.get(input.sessionId) : undefined;
    if (!s) return inner.send(input);
    if (input.type === 'session.close') return close(input, s);
    clearTimeout(s.timer);
    if (input.type === 'session.prompt') { s.promptedAt ??= Date.now(); s.turn = true; }
    const run = s.chain.then(async () => {
      await revive(s);
      // A later revival opens with what the user has chosen since.
      if (input.type === 'session.configure') {
        const c = input.changes as { model?: string | null; mode?: string | null; thinkingOption?: string | null; providerOptions?: Record<string, unknown> };
        s.open = { ...s.open, config: { ...s.open.config, ...(c.model !== undefined ? { model: c.model ?? undefined } : {}), ...(c.mode !== undefined ? { mode: c.mode ?? undefined } : {}),
          ...(c.thinkingOption !== undefined ? { thinkingOption: c.thinkingOption ?? undefined } : {}), ...(c.providerOptions ? { providerOptions: { ...s.open.config.providerOptions, ...c.providerOptions } } : {}) } };
      }
      await inner.send(input);
      if (input.type === 'session.configure') arm(input.sessionId, s);
    });
    s.chain = run.catch(() => {});
    try { await run; } catch (e) { s.turn = false; arm((input as { sessionId: string }).sessionId, s); throw e; }
  }

  return {
    version: inner.version, capabilities: [...new Set([...inner.capabilities, 'session.can_stop_runtime' as const])], send,
    onEvent(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    async close() {
      for (const s of sessions.values()) { clearTimeout(s.timer); if (!s.released) await note(s); }
      try { await inner.close(); } finally { await Promise.all([...sessions.values()].map((s) => (s.released ? undefined : settle(s)))); sessions.clear(); off(); listeners.clear(); }
    },
  };
}

export const lifecycle = (registration: ProviderRegistration, d: LifecycleDeps): ProviderRegistration =>
  ({ ...registration, connect: async (request) => withLifecycle(await registration.connect(request), d) });
