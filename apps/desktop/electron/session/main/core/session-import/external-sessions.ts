import { sql } from 'drizzle-orm';
import { sessions } from '@main/db/schema';
import {
  LOCAL_SESSION_ENGINE_PROVIDER,
  type LocalSessionEngine,
} from '@shared/core/session-import/session-import';

/** The ids a bound session answers to: what the history list indexes and what import looks an id up by. */
export const sessionNativeIds = {
  id: sessions.id,
  providerSessionId: sessions.providerSessionId,
  nativeId: sql<string | null>`json_extract(${sessions.config}, '$.nativeRecord.providerSessionId')`,
};

type Binding = Pick<typeof sessions.$inferSelect, 'id' | 'provider' | 'providerSessionId'> & { nativeId: string | null };

// Ownership includes archived sessions and outlives a missing managed copy.
// Repair checks (file equality, readability) belong to the dedicated repair flow.
export function externalSessionFilter(bindings: Binding[], originals: readonly string[]) {
  const owned = new Map<string, Set<string>>();
  for (const { id, provider, providerSessionId, nativeId } of bindings) {
    if (!provider) continue;
    const ids = owned.get(provider) ?? new Set<string>();
    owned.set(provider, ids);
    ids.add(id);
    if (providerSessionId) ids.add(providerSessionId);
    if (nativeId) ids.add(nativeId);
  }
  const codex = owned.get('codex');
  for (const id of originals) codex?.add(id);
  return (engine: LocalSessionEngine, id: string) => !owned.get(LOCAL_SESSION_ENGINE_PROVIDER[engine])?.has(id);
}
