import type { PluginServerContext } from '@getpaseo/plugin/server';
import { join } from 'node:path';
import { createController } from './server/dab/controller.ts';
import { materialize } from './server/dab/materialize.ts';
import { readBridge } from './server/dab/route.ts';
import { createManager } from './server/manager.ts';
import { contributeQuota } from './server/quota/index.ts';
import { createProviders } from './server/provider.ts';
import { devinCatalogRpc } from './shared/catalog.ts';
import { cancelRpc, installRpc, loginRpc, rollbackRpc, setChannelRpc, statusRpc } from './shared/contract.ts';
import * as dab from './shared/dab.ts';

const WATCH_MS = 10 * 60e3;

export default function contribute(server: PluginServerContext) {
  const note = (line: string) => console.log(`devin-cli: ${line}`);
  const stateDir = process.env.DAB_STATE_DIR ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '.', '.devin-acp-bridge');
  let runtime: ReturnType<typeof materialize> | null = null; const files = () => (runtime ??= materialize(stateDir));
  const manager = createManager({ note }); const providers = createProviders(manager, note, { stateDir, runTs: () => files().runTs });
  // Instruction delivery: the status and the update of the bridge. The update runs only when the user asks for it.
  const controller = createController({ stateDir, get recertify() { return files().recertify; } }, server.notifications);
  server.handle(dab.statusRpc, () => controller.status());
  server.handle(dab.setChannelRpc, async ({ channel }) => { controller.setChannel(channel); return {}; });
  server.handle(dab.updateRpc, () => controller.start());
  const stopQuota = contributeQuota(server, (id) => id === 'devin-acp' || providers.registrations.some((p) => p.id === id));
  // Without a setup there is nothing to watch, and no reason to ask for one.
  const check = () => { if (readBridge(stateDir)) void controller.watch().catch((e) => console.error('devin-cli: bridge check failed:', String((e as Error).message))); };
  const first = setTimeout(check, 5000); const timer = setInterval(check, WATCH_MS);
  for (const provider of providers.registrations) server.registerProvider(provider);
  server.handle(devinCatalogRpc, async ({ refresh }) => providers.catalog(refresh));
  server.handle(statusRpc, ({ refresh }) => manager.status(refresh));
  server.handle(setChannelRpc, ({ channel }) => { manager.setChannel(channel); return {}; });
  // Started only by the user; the screen follows the progress through the status.
  server.handle(installRpc, () => ({ started: manager.install().started }));
  server.handle(rollbackRpc, () => ({ started: manager.rollback().started }));
  server.handle(loginRpc, () => ({ started: manager.login().started }));
  server.handle(cancelRpc, () => { manager.cancel(); return {}; });
  return () => { stopQuota(); clearTimeout(first); clearInterval(timer); manager.cancel(); };
}
