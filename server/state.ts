import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { channelId, type ChannelId } from '../shared/contract.ts';
import { stateFile, type Env } from './paths.ts';

const migration = z.tuple([z.number(), z.string()]);          // [version, checksum]
export type Migration = z.infer<typeof migration>;
const channelState = z.object({
  active: z.string().nullable().default(null),
  exe: z.string().nullable().default(null),                   // for the other plugins
  previous: z.string().nullable().default(null),
  skipped: z.string().nullable().default(null),
  installed: z.array(z.string()).default([]),                 // only versions this plugin installed are ever removed by it
  known: z.record(z.string(), z.array(migration)).default({}),
});
const stateSchema = z.object({
  schema: z.literal(1).default(1),
  channel: channelId.default('next'),
  /** Asking Devin for the remaining quota sends the CLI's login key to Devin, so it is off until the user turns it on. */
  quota: z.boolean().default(false),
  /** Minutes an idle conversation keeps its Devin process; 0 keeps it for as long as Paseo does. */
  releaseIdleMinutes: z.number().int().min(0).default(0),
  /** Certify instruction delivery again by itself after Devin changed. It spends model turns, so it is off until the user turns it on. */
  autoRecertify: z.boolean().default(false),
  /** What the last automatic certification was started for, so that a failing one is not repeated. */
  autoAttempt: z.string().default(''),
  channels: z.object({ next: channelState.prefault({}), stable: channelState.prefault({}) }).prefault({}),
});
export type State = z.infer<typeof stateSchema>;
export type ChannelState = z.infer<typeof channelState>;

export function readState(env: Env = process.env): State {
  const file = stateFile(env);
  return stateSchema.parse(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
}
export function updateState(change: (s: State) => void, env: Env = process.env): State {
  const file = stateFile(env); const s = readState(env); change(s);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(s, null, 2)); renameSync(tmp, file);
  return s;
}
export const updateChannel = (channel: ChannelId, change: (c: ChannelState) => void, env: Env = process.env) =>
  updateState((s) => change(s.channels[channel]), env).channels[channel];
