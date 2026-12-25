import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { agentCapabilitiesChangedChannel } from '@shared/core/agents/agentEvents';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { readCodexModelMetadata } from './platform-fast-mode';

type Effort = AgentPayload['capabilities']['effort'] | undefined;
type Binary = { path: string | null | undefined; version: string | null | undefined };

/**
 * By installed binary (path and version): the levels its model table names. A codex that could not be asked names none
 * for the rest of the run; a new version is a new key.
 */
const tables = new Map<string, { levels?: ReadonlySet<string>; read: Promise<ReadonlySet<string>> }>();

async function namedLevels(read: () => Promise<string>): Promise<ReadonlySet<string>> {
  const { models } = JSON.parse(await read()) as { models: { supported_reasoning_levels?: { effort: string }[] }[] };
  return new Set(models.flatMap((model) => (model.supported_reasoning_levels ?? []).map(({ effort }) => effort)));
}

function tableOf(providerId: string, binary: Binary, read: () => Promise<string>) {
  if (providerId !== 'codex' || !binary.path) return null;
  const key = `${binary.path}\0${binary.version}`;
  const held = tables.get(key);
  if (held) return held;
  const table: { levels?: ReadonlySet<string>; read: Promise<ReadonlySet<string>> } = {
    read: namedLevels(read).then(
      (levels) => {
        table.levels = levels;
        // An agent list may have answered without them; pages read it again.
        events.emit(agentCapabilitiesChangedChannel, { providerId });
        return levels;
      },
      (error: unknown) => {
        log.warn('[installed-effort] codex model table unavailable; its declared-only levels are not offered', { error: String(error) });
        return (table.levels = new Set<string>());
      },
    ),
  };
  tables.set(key, table);
  return table;
}

function keepNamed<T extends Effort>(effort: T, named: ReadonlySet<string> | undefined): T {
  if (effort?.kind !== 'selectable' || !effort.declaredOnlyOptions) return effort;
  const declaredOnlyOptions = Object.fromEntries(Object.entries(effort.declaredOnlyOptions).filter(([id]) => named?.has(id)));
  return { ...effort, declaredOnlyOptions } as T;
}

/**
 * The capability with only the declared-only levels the installed codex names in its own table: a codex that does not
 * name one is neither offered it nor handed the word (0.136.0 does not start on it).
 */
export async function installedEffortCapability<T extends Effort>(
  providerId: string,
  effort: T,
  binary: Binary,
  read: () => Promise<string> = readCodexModelMetadata,
): Promise<T> {
  if (effort?.kind !== 'selectable' || !effort.declaredOnlyOptions) return effort;
  return keepNamed(effort, await tableOf(providerId, binary, read)?.read);
}

/**
 * The same for the agent list, which pages and new sessions wait on: it waits for codex only while a saved model has
 * Persistent. Otherwise it answers with what is known, and the pages read again once the table arrives.
 */
export async function listedEffortCapability<T extends Effort>(
  providerId: string,
  effort: T,
  binary: Binary,
  read: () => Promise<string> = readCodexModelMetadata,
  declared: () => Promise<boolean> = async () => (await import('./custom-models')).hasPersistentCustomModel(),
): Promise<T> {
  if (effort?.kind !== 'selectable' || !effort.declaredOnlyOptions) return effort;
  const table = tableOf(providerId, binary, read);
  if (!table || table.levels) return keepNamed(effort, table?.levels);
  return keepNamed(effort, await declared() ? await table.read : undefined);
}
