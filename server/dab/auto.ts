// Starts the certification by itself when the user allowed it. One attempt per situation and day: a failing one spends model turns.
import type { DabStatus } from '../../shared/dab.ts';

export type AutoDeps = { enabled: () => boolean; status: () => Promise<DabStatus>; start: () => unknown; now?: () => number; last: { get(): string; set(key: string): void } };
export async function autoRecertify(d: AutoDeps): Promise<boolean> {
  if (!d.enabled()) return false;
  const status = await d.status(); if (status.running) return false;
  const due = status.targets.filter((t) => t.state === 'update_required' || t.state === 'expiring');
  if (!due.length) return false;
  const day = Math.floor((d.now ?? Date.now)() / 86_400_000);
  const key = `${day}|${status.cli.exe ?? ''}|${due.map((t) => `${t.id}:${t.state}`).join(',')}`;
  if (key === d.last.get()) return false;
  d.last.set(key); d.start(); return true;
}
