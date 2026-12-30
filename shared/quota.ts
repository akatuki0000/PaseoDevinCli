// What is left of the account's Devin quota. Asked from Devin only while the user has turned it on.
import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const quota = z.object({
  enabled: z.boolean(),
  // False: no value; `reason` says why.
  live: z.boolean(),
  reason: z.string().optional(),
  windows: z.array(z.object({ id: z.string(), remaining: z.number() })),
});
export type Quota = z.infer<typeof quota>;
/** The current value at once, then each new one. */
export const quotaChanged = defineSubscription({ name: "devin.quota.changed", input: z.object({}), event: quota });
export const refreshQuota = defineRpc({ name: "devin.quota.refresh", input: z.object({}), output: quota });
export const setQuotaEnabled = defineRpc({ name: "devin.quota.set-enabled", input: z.object({ enabled: z.boolean() }), output: quota });

const NAMES: Record<string, string> = { daily: "日", weekly: "週" };
/** "日 88% · 週 94%"; empty when there is no value. */
export const quotaText = (q: Pick<Quota, "windows">) =>
  q.windows.map((w) => (NAMES[w.id] ?? w.id) + " " + Math.round(w.remaining) + "%").join(" · ");
