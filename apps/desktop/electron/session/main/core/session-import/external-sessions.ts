import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import {
  LOCAL_SESSION_ENGINE_PROVIDER,
  type ListLocalSessionsParams,
  type LocalSessionEngine,
} from '@shared/core/session-import/session-import';
import { boundCodexOriginals } from './codex-import-identity';
import { getLocalSessionSource } from './host-source';

type Binding = Pick<typeof sessions.$inferSelect, 'id' | 'provider' | 'providerSessionId' | 'config'>;

// Ownership includes archived sessions and outlives a missing managed copy.
// Repair checks (file equality, readability) belong to the history and repair views.
export async function externalSessionFilter(bindings: Binding[]) {
  const owned = new Map<string, Set<string>>();
  const codexSessions = new Set<string>();
  for (const { id, provider, providerSessionId, config } of bindings) {
    if (!provider) continue;
    const ids = owned.get(provider) ?? new Set<string>();
    owned.set(provider, ids);
    ids.add(id);
    if (providerSessionId) ids.add(providerSessionId);
    if (config?.nativeRecord) ids.add(config.nativeRecord.providerSessionId);
    if (provider === 'codex') codexSessions.add(id);
  }
  if (codexSessions.size) {
    for (const id of await boundCodexOriginals(codexSessions)) owned.get('codex')!.add(id);
  }
  return (engine: LocalSessionEngine, id: string) => !owned.get(LOCAL_SESSION_ENGINE_PROVIDER[engine])?.has(id);
}

export async function listExternalSessions(params: ListLocalSessionsParams) {
  const bindings = await db.select({
    id: sessions.id, provider: sessions.provider, providerSessionId: sessions.providerSessionId, config: sessions.config,
  }).from(sessions);
  return getLocalSessionSource().list({ ...params, managed: undefined, include: await externalSessionFilter(bindings) });
}
