import type { PluginServerContext } from '@getpaseo/plugin/server';
import { createManager } from './server/manager.ts';
import { createProviders } from './server/provider.ts';
import { devinCatalogRpc } from './shared/catalog.ts';
import { cancelRpc, installRpc, loginRpc, rollbackRpc, setChannelRpc, statusRpc } from './shared/contract.ts';

export default function contribute(server: PluginServerContext) {
  const note = (line: string) => console.log(`devin-cli: ${line}`);
  const manager = createManager({ note }); const providers = createProviders(manager, note);
  for (const provider of providers.registrations) server.registerProvider(provider);
  server.handle(devinCatalogRpc, async ({ refresh }) => providers.catalog(refresh));
  server.handle(statusRpc, ({ refresh }) => manager.status(refresh));
  server.handle(setChannelRpc, ({ channel }) => { manager.setChannel(channel); return {}; });
  // Started only by the user; the screen follows the progress through the status.
  server.handle(installRpc, () => ({ started: manager.install().started }));
  server.handle(rollbackRpc, () => ({ started: manager.rollback().started }));
  server.handle(loginRpc, () => ({ started: manager.login().started }));
  server.handle(cancelRpc, () => { manager.cancel(); return {}; });
  return () => manager.cancel();
}
