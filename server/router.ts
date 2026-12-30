// Paseo keeps one connection per provider for as long as it runs. This connection picks the CLI for each conversation instead:
// new ones use the channel and version selected now, saved ones the channel they were created with (each channel has its own database).
import type { ProviderConnection, ProviderEvent, ProviderInput, ProviderPersistence } from '@getpaseo/plugin/server/provider';
import { CHANNEL_LABEL, channelId, type ChannelId } from '../shared/contract.ts';

export type Target = { channel: ChannelId; exe: string };
export type RouterDeps = {
  selected: () => ChannelId;
  /** The version in use on a channel, or null when none is installed. */
  exe: (channel: ChannelId) => string | null;
  connect: (target: Target) => Promise<ProviderConnection>;
  notInstalled: string;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The channel a conversation was created with; null for one saved without it. */
export function pinnedChannel(p: ProviderPersistence | undefined): ChannelId | null {
  const found = channelId.safeParse(isObject(p?.data) ? p.data['channel'] : undefined); return found.success ? found.data : null;
}
const pin = (p: ProviderPersistence, channel: ChannelId): ProviderPersistence => (isObject(p.data) ? { ...p, data: { ...p.data, channel } } : p);

export async function connectRouted(d: RouterDeps): Promise<ProviderConnection> {
  const inner = new Map<string, Promise<ProviderConnection>>();      // by executable; an idle one holds no process
  const sessions = new Map<string, ProviderConnection>();
  const instructions = new Map<string, string>();                    // new session -> system prompt Devin will not see
  const opening = new Map<string, string>();                         // request -> session, until it is ready
  const waiting = new Set<string>(); const canceled = new Set<string>();
  const listeners = new Set<(e: ProviderEvent) => void>();
  let closed = false;

  function target(p?: ProviderPersistence): Target {
    const pinned = pinnedChannel(p); const channel = pinned ?? d.selected(); const exe = d.exe(channel);
    if (exe) return { channel, exe };
    throw new Error(pinned ? `この会話は ${CHANNEL_LABEL[pinned]} 版の Devin CLI で作成されました。設定 > プラグイン > Devin CLI で ${CHANNEL_LABEL[pinned]} を取得してください` : d.notInstalled);
  }
  function emit(channel: ChannelId, from: ProviderConnection, e: ProviderEvent) {
    if (e.type === 'session.closed' && sessions.get(e.sessionId) === from) { sessions.delete(e.sessionId); instructions.delete(e.sessionId); }
    if (e.type === 'request.failed') { const id = opening.get(e.requestId); if (id) sessions.delete(id); }
    if ((e.type === 'request.failed' || e.type === 'session.ready') && e.requestId) opening.delete(e.requestId);
    if ((e.type === 'session.opened' || e.type === 'session.persistence') && e.persistence) e = { ...e, persistence: pin(e.persistence, channel) };
    else if (e.type === 'sessions') e = { ...e, sessions: e.sessions.map((s) => ({ ...s, persistence: pin(s.persistence, channel) })) };
    for (const l of listeners) l(e);
  }
  function open(t: Target): Promise<ProviderConnection> {
    if (closed) return Promise.reject(new Error('Devin CLI の接続は終了しています'));
    const have = inner.get(t.exe); if (have) return have;
    const made = d.connect(t).then((c) => { c.onEvent((e) => emit(t.channel, c, e)); return c; });
    inner.set(t.exe, made); made.catch(() => { if (inner.get(t.exe) === made) inner.delete(t.exe); });
    return made;
  }

  // Devin ignores a system prompt over ACP. Say so once, unless the first message already carries the instructions
  // (the sidebar puts them there).
  function warnIfDropped({ sessionId, prompt }: Extract<ProviderInput, { type: 'session.prompt' }>) {
    const system = instructions.get(sessionId); if (!system || prompt.input.type !== 'message') return;
    instructions.delete(sessionId);
    const text = prompt.input.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n').replaceAll('\r\n', '\n');
    if (text.includes(system.replaceAll('\r\n', '\n'))) return;
    for (const l of listeners) l({ type: 'session.notice', sessionId, notice: {
      id: 'devin-cli:system-prompt', severity: 'warning', title: 'プロファイルの指示は Devin に届いていません',
      description: 'Devin CLI はシステムプロンプトを受け取りません。指示を最初のメッセージに含めるか、DAB のプロバイダーを使ってください。',
    } });
  }

  // Without the selected channel, conversations of the other one can still be continued.
  const other = (['next', 'stable'] as const).find((c) => d.exe(c));
  const first = await open(d.exe(d.selected()) || !other ? target() : { channel: other, exe: d.exe(other)! });

  async function send(input: ProviderInput): Promise<void> {
    if (input.type === 'request.cancel') {
      if (waiting.has(input.requestId)) canceled.add(input.requestId);      // not handed to a CLI yet
      for (const c of await Promise.allSettled(inner.values())) if (c.status === 'fulfilled') await c.value.send(input);
      return;
    }
    if ('sessionId' in input && input.type !== 'session.open') {
      const c = sessions.get(input.sessionId); if (!c) throw new Error(`Unknown session: ${input.sessionId}`);
      if (input.type === 'session.prompt') warnIfDropped(input);
      return c.send(input);
    }
    const { requestId } = input; waiting.add(requestId);
    try {
      const c = await open(target('persistence' in input ? input.persistence : undefined));
      if (canceled.has(requestId)) return;
      if (input.type !== 'session.open') return await c.send(input);
      sessions.set(input.sessionId, c); opening.set(requestId, input.sessionId);
      const system = input.config.systemPrompt?.trim();
      if (system && !input.persistence) instructions.set(input.sessionId, system); else instructions.delete(input.sessionId);
      try { await c.send(input); } catch (e) { sessions.delete(input.sessionId); opening.delete(requestId); throw e; }
    } finally { waiting.delete(requestId); canceled.delete(requestId); }
  }
  return {
    version: first.version, capabilities: first.capabilities, send,
    onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async close() {
      closed = true;
      for (const c of await Promise.allSettled(inner.values())) if (c.status === 'fulfilled') await c.value.close();
      inner.clear(); sessions.clear(); instructions.clear(); listeners.clear();
    },
  };
}
