import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const channelId = z.enum(['next', 'stable']);
export type ChannelId = z.infer<typeof channelId>;
export const CHANNEL_LABEL: Record<ChannelId, string> = { next: 'NEXT', stable: '無印' };

/** `blocked`: the database holds migrations the version does not know. `unknown`: it could not be determined. */
export const compatibility = z.object({ state: z.enum(['ok', 'blocked', 'unknown']), detail: z.string() });
export type Compatibility = z.infer<typeof compatibility>;

export const cliStatus = z.object({
  channel: channelId,
  root: z.string(),
  active: z.string().nullable(),
  latest: z.string().nullable(),
  updateAvailable: z.boolean(),
  /** The version the user went back from; not offered again until a newer one appears. */
  skipped: z.string().nullable(),
  previous: z.object({ version: z.string(), rollback: compatibility }).nullable(),
  auth: z.enum(['logged_in', 'logged_out', 'unknown']),
  problem: z.string().nullable(),
  operation: z.object({
    running: z.enum(['install', 'rollback', 'login']).nullable(),
    progress: z.string().nullable(),
    loginUrl: z.string().nullable(),
    lastResult: z.enum(['ok', 'failed']).nullable(),
    log: z.array(z.string()),
  }),
});
export type CliStatus = z.infer<typeof cliStatus>;

const none = z.object({});
const started = z.object({ started: z.boolean() });
export const statusRpc = defineRpc({ name: 'devin-cli.status', input: z.object({ refresh: z.boolean().optional() }), output: cliStatus });
export const setChannelRpc = defineRpc({ name: 'devin-cli.set-channel', input: z.object({ channel: channelId }), output: none });
export const installRpc = defineRpc({ name: 'devin-cli.install', input: none, output: started });
export const rollbackRpc = defineRpc({ name: 'devin-cli.rollback', input: none, output: started });
export const loginRpc = defineRpc({ name: 'devin-cli.login', input: none, output: started });
export const cancelRpc = defineRpc({ name: 'devin-cli.cancel', input: none, output: none });
