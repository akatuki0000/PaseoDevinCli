// The quota is asked from Devin only after the user turned it on, with the login of the selected channel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDevinKey } from '../server/quota/request.ts';
import { readDevinUsage } from '../server/quota/usage.ts';
import { readState } from '../server/state.ts';

test('off by default', () => { assert.equal(readState({ PASEO_DEVIN_CLI_STATE_DIR: mkdtempSync(join(tmpdir(), 'q-')) }).quota, false); });

test('the key of the selected channel, for the official server only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'q-')); const env = { APPDATA: dir, PASEO_DEVIN_CLI_STATE_DIR: dir };
  const cred = (server: string) => `api_server_url = "${server}"\nwindsurf_api_key = "k-next"\n`;
  mkdirSync(join(dir, 'devin', 'cli-next'), { recursive: true });
  writeFileSync(join(dir, 'devin', 'cli-next', 'credentials.toml'), cred('https://server.codeium.com'));
  assert.equal(await readDevinKey(env), 'k-next');
  writeFileSync(join(dir, 'devin', 'cli-next', 'credentials.toml'), cred('https://other.example'));
  assert.equal(await readDevinKey(env), null);
});

test('no saved value of another app stands in for a failed request', async () => {
  assert.deepEqual(await readDevinUsage({ key: async () => 'k', plan: async () => { throw Error('down'); } }), { status: 'error', error: 'down' });
  assert.equal((await readDevinUsage({ key: async () => null })).status, 'error');
  const ok = await readDevinUsage({ key: async () => 'k', plan: async () => ({ planName: 'Pro', quota: { dailyRemainingPercent: 88, weeklyRemainingPercent: 94 } }) });
  assert.equal(ok.status, 'available');
});
