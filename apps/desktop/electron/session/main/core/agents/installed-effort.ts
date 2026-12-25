import { events } from '@main/lib/events';
import { log } from '@main/lib/logger';
import { agentCapabilitiesChangedChannel } from '@shared/core/agents/agentEvents';
import type { AgentPayload } from '@shared/core/agents/agent-payload';
import { readCodexModelMetadata } from './platform-fast-mode';

type Effort = AgentPayload['capabilities']['effort'] | undefined;
type Binary = { path: string | null | undefined; version: string | null | undefined };

/** How long callers wait for the first read of a binary, all of them against the same deadline. */
const ANSWER_MS = 10_000;
/** The read itself goes on long after that (a first launch on Windows waits for a virus scan); this only ends a hung one. */
const HUNG_MS = 5 * 60_000;

type Table = {
  /** Set when codex answers, however late. */
  levels?: ReadonlySet<string>;
  /** It could not be asked: the next launch that needs the table asks again. */
  failed?: true;
  /** What a launch or a list may wait for: the answer, or nothing once the deadline has passed. */
  inTime: Promise<ReadonlySet<string> | undefined>;
};

/** By installed binary (path and version): the levels its model table names. */
const tables = new Map<string, Table>();
const askCodex = () => readCodexModelMetadata(HUNG_MS);

async function namedLevels(read: () => Promise<string>): Promise<ReadonlySet<string>> {
  const { models } = JSON.parse(await read()) as { models: { supported_reasoning_levels?: { effort: string }[] }[] };
  return new Set(models.flatMap((model) => (model.supported_reasoning_levels ?? []).map(({ effort }) => effort)));
}

/** The table of this binary, asking for it when nobody has; `retry` asks again after a failure, without anyone waiting. */
function tableOf(providerId: string, binary: Binary, read: () => Promise<string>, retry = false): Table | null {
  if (providerId !== 'codex' || !binary.path) return null;
  const key = `${binary.path}\0${binary.version}`;
  const held = tables.get(key);
  if (held && !(retry && held.failed)) return held;
  const table: Table = { inTime: Promise.resolve(undefined) };
  tables.set(key, table);
  const answer = namedLevels(read).then(
    (levels) => {
      table.levels = levels;
      // A list or a launch may have gone on without them; pages read the agents again.
      events.emit(agentCapabilitiesChangedChannel, { providerId });
      return levels;
    },
    (error: unknown) => {
      table.failed = true;
      log.warn('[installed-effort] codex model table unavailable; its declared-only levels are not offered', { error: String(error) });
      return undefined;
    },
  );
  if (!held) {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    table.inTime = Promise.race([answer, new Promise<undefined>((resolve) => { deadline = setTimeout(resolve, ANSWER_MS); })])
      .finally(() => clearTimeout(deadline));
  }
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
  read: () => Promise<string> = askCodex,
): Promise<T> {
  if (effort?.kind !== 'selectable' || !effort.declaredOnlyOptions) return effort;
  const table = tableOf(providerId, binary, read, true);
  return keepNamed(effort, table?.levels ?? await table?.inTime);
}

/**
 * The same for the agent list, which pages and new sessions wait on: it waits for codex only while a saved model has
 * Persistent. Otherwise it answers with what is known, and the pages read again once the table arrives.
 */
export async function listedEffortCapability<T extends Effort>(
  providerId: string,
  effort: T,
  binary: Binary,
  read: () => Promise<string> = askCodex,
  declared: () => Promise<boolean> = async () => (await import('./custom-models')).hasPersistentCustomModel(),
): Promise<T> {
  if (effort?.kind !== 'selectable' || !effort.declaredOnlyOptions) return effort;
  const table = tableOf(providerId, binary, read);
  if (!table || table.levels) return keepNamed(effort, table?.levels);
  return keepNamed(effort, await declared() ? await table.inTime : undefined);
}
