// Which processes a conversation was left with. paseo-sidebar-enhanced reads this file too, before it loads a conversation itself.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stateFile, type Env } from '../paths.ts';
import { pidAlive, type Holder } from './probe.ts';

/** `stuck`: the processes were told to end and did not. `owner`: the plugin process that opened them. */
export type Held = { owner: number; stuck: boolean; holders: Holder[] };
export const recordsFile = (env: Env = process.env) => join(dirname(stateFile(env)), 'runtime.json');

export function createRecords(file: string = recordsFile()) {
  const read = (): Record<string, Held> => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; } catch { return {}; } };
  const write = (all: Record<string, Held>) => {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(all, null, 1)); renameSync(tmp, file);
  };
  return {
    get: (session: string): Held | undefined => read()[session],
    set(session: string, held: Held | null) {
      const all = read(); if (held) all[session] = held; else if (!(session in all)) return; else delete all[session]; write(all);
    },
  };
}
export type Records = ReturnType<typeof createRecords>;
/** Left behind: told to end and still there, or opened by a plugin process that is gone. */
export const leftBehind = (h: Held) => h.stuck || !pidAlive(h.owner);
