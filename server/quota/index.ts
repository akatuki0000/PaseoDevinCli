// The quota line and Paseo's usage list share one reader. Nothing reads the login key while this is turned off.
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { z } from 'zod';
import { quotaChanged, refreshQuota, setQuotaEnabled, type Quota } from '../../shared/quota.ts';
import { readState, updateState } from '../state.ts';
import { createUsageFeed, quotaOf } from './feed.ts';
import { readDevinKey } from './request.ts';
import { readDevinUsage } from './usage.ts';

const OFF: Quota = { enabled: false, live: false, windows: [] };

export function contributeQuota(server: PluginServerContext, isDevin: (provider: string) => boolean) {
  const enabled = () => readState().quota;
  const feed = createUsageFeed(async () => (enabled() ? readDevinUsage() : { status: 'error', error: '残量の表示はオフです' }));
  const sinks = new Set<(q: Quota) => void>();
  const current = async (): Promise<Quota> => (enabled() ? { enabled: true, ...quotaOf(await feed.read()) } : OFF);
  server.handle(quotaChanged, (_input, { push }) => {
    sinks.add(push);
    if (!enabled()) { push(OFF); return () => { sinks.delete(push); }; }
    const stop = feed.subscribe((q) => push(enabled() ? { enabled: true, ...q } : OFF));
    return () => { sinks.delete(push); stop(); };
  });
  server.handle(refreshQuota, current);
  server.handle(setQuotaEnabled, async ({ enabled: on }) => {
    updateState((s) => { s.quota = on; });
    const q = await current(); for (const sink of sinks) sink(q); return q;
  });
  const removeHook = server.addHook('agent.turn.after', async ({ agent }) => { if (enabled() && isDevin(agent.provider)) feed.turnEnded(); });
  server.registerUsageSource({
    id: 'devin-cli', label: 'Devin',
    input: z.object({}), cacheTtlMs: 60000,
    async discover() { return enabled() && (await readDevinKey()) ? [{ key: 'devin-cli', label: 'Devin', harness: 'Devin', input: {} }] : []; },
    async fetch() { return feed.read(); },
  });
  return () => { removeHook(); sinks.clear(); feed.close(); };
}
