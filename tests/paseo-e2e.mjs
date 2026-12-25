// Manual check against an isolated Paseo on port 6790 that has this plugin installed: node tests/paseo-e2e.mjs [login|turn]
import { DaemonClient } from '../node_modules/@getpaseo/client/dist/daemon-client.js';
const c = new DaemonClient({ url: 'ws://127.0.0.1:6790/ws', clientId: 'devin-cli-e2e', clientType: 'cli' });
const rpc = (name, input = {}) => c.invokePluginRpc('devin-cli', `devin-cli.${name}`, input);
const brief = (s) => JSON.stringify({ channel: s.channel, active: s.active, latest: s.latest, update: s.updateAvailable, previous: s.previous, skipped: s.skipped, auth: s.auth, problem: s.problem, last: s.operation.lastResult, log: s.operation.log });
const settle = async () => { for (;;) { const s = await rpc('status'); if (!s.operation.running) return s; await new Promise((r) => setTimeout(r, 300)); } };
setTimeout(() => { console.log('TIMEOUT'); process.exit(2); }, 55000).unref();
try {
  await c.connect();
  console.log('status  ', brief(await rpc('status', { refresh: true })));
  await rpc('rollback'); console.log('rollback', brief(await settle()));
  await rpc('install'); console.log('update  ', brief(await settle()));
  await rpc('set-channel', { channel: 'next' }); console.log('next    ', brief(await rpc('status')));
  await rpc('set-channel', { channel: 'stable' }); console.log('stable  ', brief(await rpc('status')));
  await rpc('install').then((r) => console.log('install again', JSON.stringify(r))); console.log('latest  ', brief(await settle()));
  const bad = await rpc('set-channel', { channel: 'x' }).then(() => 'ACCEPTED', () => 'rejected'); console.log('bad input', bad);
} catch (e) { console.log('ERR', String(e?.stack ?? e).slice(0, 700)); process.exitCode = 1; }
await c.close().catch(() => {}); process.exit();
