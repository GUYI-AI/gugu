import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { KV } from '@main/db/kv';
import { sessions } from '@main/db/schema';
import type { ReportedSessionModel } from './session-model-fact';

// The runtime's selected model is an observation, distinct from the choice used to start it.
// In particular, an omitted startup model is not evidence that a running session has no model.
const reportedModels = new KV<Record<string, ReportedSessionModel>>('session-reported-model');
const pending = new Map<string, Promise<void>>();
const recorded = new Map<string, string>();

/** Persist the same provider-reported selection the live model menu displays. Never read a CLI default. */
export function recordReportedSessionModel(sessionId: string, modelId: string, source?: ReportedSessionModel['source']): Promise<void> {
  const value = modelId.trim();
  if (!value) return Promise.reject(new Error(`session ${sessionId} reported an empty model`));
  const key = JSON.stringify([source, value]);
  const write = (pending.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(async () => {
    if (recorded.get(sessionId) === key) return;
    // Runtime-only views have no durable conversation of their own.
    const [row] = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId));
    if (!row) return;
    await reportedModels.setOrThrow(sessionId, { modelId: value, ...(source ? { source } : {}) });
    recorded.set(sessionId, key);
  });
  pending.set(sessionId, write);
  const clear = () => { if (pending.get(sessionId) === write) pending.delete(sessionId); };
  void write.then(clear, clear);
  return write;
}

/** One selected-page read; wait for observations already received by the host before answering. */
export async function sessionReportedModels(sessionIds: readonly string[]): Promise<Map<string, ReportedSessionModel>> {
  await Promise.all(sessionIds.map(id => pending.get(id)));
  return reportedModels.getMany(sessionIds);
}

export async function forgetReportedSessionModel(sessionId: string): Promise<void> {
  await pending.get(sessionId);
  await reportedModels.delOrThrow(sessionId);
  recorded.delete(sessionId);
}
