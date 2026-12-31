// What happens to Devin processes and to the certification without the user asking each time.
import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const RELEASE_CHOICES = [0, 10, 30, 60] as const;
export const runtimeSettings = z.object({ releaseIdleMinutes: z.number().int().min(0), autoRecertify: z.boolean() });
export type RuntimeSettings = z.infer<typeof runtimeSettings>;
export const getRuntimeRpc = defineRpc({ name: 'devin-cli.runtime.get', input: z.object({}), output: runtimeSettings });
export const setRuntimeRpc = defineRpc({ name: 'devin-cli.runtime.set', input: runtimeSettings.partial(), output: runtimeSettings });
