import { log } from '@main/lib/logger';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { readCodexModelMetadata } from './platform-fast-mode';

/** By installed binary (path and version): the levels its model table names. */
const tables = new Map<string, Promise<ReadonlySet<string>>>();

async function namedLevels(read: () => Promise<string>): Promise<ReadonlySet<string>> {
  const { models } = JSON.parse(await read()) as { models: { supported_reasoning_levels?: { effort: string }[] }[] };
  return new Set(models.flatMap((model) => (model.supported_reasoning_levels ?? []).map(({ effort }) => effort)));
}

/**
 * The capability with only the declared-only levels the installed codex names in its own table: a codex that does not
 * name one is neither offered it nor handed the word (0.136.0 does not start on it).
 */
export async function installedEffortCapability<T extends AgentPayload['capabilities']['effort'] | undefined>(
  providerId: string,
  effort: T,
  binary: { path: string | null | undefined; version: string | null | undefined },
  read: () => Promise<string> = readCodexModelMetadata,
): Promise<T> {
  if (effort?.kind !== 'selectable' || !effort.declaredOnlyOptions) return effort;
  let named: ReadonlySet<string> = new Set();
  if (providerId === 'codex' && binary.path) {
    const key = `${binary.path}\0${binary.version}`;
    const table = tables.get(key) ?? namedLevels(read);
    tables.set(key, table);
    try {
      named = await table;
    } catch (error) {
      tables.delete(key);
      log.warn('[installed-effort] codex model table unavailable; its declared-only levels are not offered', { error: String(error) });
    }
  }
  const declaredOnlyOptions = Object.fromEntries(Object.entries(effort.declaredOnlyOptions).filter(([id]) => named.has(id)));
  return { ...effort, declaredOnlyOptions } as T;
}
