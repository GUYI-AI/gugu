import { sqlite } from '@main/db/client';
import { tapMainEvents } from '@main/lib/events';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { ACTIVITY_KEY_PREFIX } from '../sessions/session-conversation-activity';
import { READ_KEY_PREFIX } from '../sessions/session-conversation-read';
import { START_FAILURE_KEY_PREFIX } from './start-failures';

/**
 * What may have moved in the session list since it was last asked. `all`: nothing can say which row.
 */
export type SessionListChanges = 'all' | { sessions: Set<string>; projects: Set<string>; workspaces: Set<string> };

type Kind = 'session' | 'project' | 'workspace';

const TABLE = 'session_list_changes';

/** One trigger statement noting `id` once. Unqualified: a trigger's body may not name a schema, and `temp` wins. */
const note = (kind: Kind, id: string) =>
  `INSERT INTO ${TABLE} SELECT '${kind}', ${id} WHERE ${id} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE kind = '${kind}' AND id = ${id});`;

type Noted = (row: 'NEW' | 'OLD') => string;

/** A trigger per write to `table`; an update notes both the row it was and the row it is. */
function triggers(table: string, noted: Noted, { when, updateOf }: { when?: (row: 'NEW' | 'OLD') => string; updateOf?: string } = {}): string {
  return (['insert', 'update', 'delete'] as const).map((write) => {
    const rows = write === 'insert' ? ['NEW'] as const : write === 'delete' ? ['OLD'] as const : ['OLD', 'NEW'] as const;
    const columns = write === 'update' && updateOf ? ` OF ${updateOf}` : '';
    const condition = when ? ` WHEN ${rows.map(when).join(' OR ')}` : '';
    return `CREATE TEMP TRIGGER ${TABLE}_${table}_${write} AFTER ${write.toUpperCase()}${columns} ON main.${table}${condition} BEGIN ${rows.map(noted).join(' ')} END;`;
  }).join('\n');
}

const kvPrefixes = [ACTIVITY_KEY_PREFIX, READ_KEY_PREFIX, START_FAILURE_KEY_PREFIX];
const sessionKey = (row: 'NEW' | 'OLD') => kvPrefixes.map(prefix => `${row}.key GLOB '${prefix}*'`).join(' OR ');

/** Every table a list row is read from (`session-list.ts`). */
const INSTALL = [
  `CREATE TEMP TABLE ${TABLE} (kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;`,
  triggers('sessions', row => note('session', `${row}.id`)),
  triggers('kv', row => note('session', `substr(${row}.key, instr(${row}.key, ':') + 1)`), { when: sessionKey }),
  triggers('automations', row => note('session', `${row}.agent_session_id`)),
  triggers('automation_runs', row => note('session', `(SELECT agent_session_id FROM automations WHERE automations.id = ${row}.automation_id)`)),
  triggers('projects', row => note('project', `${row}.id`)),
  // Not every column: a workspace's branch and line counts are rewritten often and no list row shows them. Its project
  // too: a project with no folder of its own is listed while it has a workspace.
  triggers('workspaces', row => `${note('workspace', `${row}.id`)} ${note('project', `${row}.project_id`)}`, { updateOf: 'path, kind, type, location, project_id' }),
].join('\n');

/** The sessions a live reply preview announced: it is held in memory (`session-conversation-live.ts`), in no table. */
const announced = new Set<string>();
let listening = false;
let dataVersion: unknown;

/**
 * @@@session-list-changes - The database says which rows moved: TEMP triggers on this connection, the only one that
 * writes these tables here, note the session, project or workspace of every write, in the writer's own transaction
 * (❌ no writer has to remember to announce it). `all` on a connection's first ask, and when another connection has
 * committed since the last one (`data_version`).
 */
export function takeSessionListChanges(): SessionListChanges {
  if (!listening) {
    listening = true;
    tapMainEvents((channel, data) => {
      const sessionId = channel === sessionChangedChannel.name ? (data as { sessionId?: unknown } | null)?.sessionId : undefined;
      if (typeof sessionId === 'string') announced.add(sessionId);
    });
  }
  const version = sqlite.pragma('data_version', { simple: true });
  const installed = sqlite.prepare(`SELECT 1 FROM sqlite_temp_master WHERE type = 'table' AND name = ?`).get(TABLE);
  if (!installed) sqlite.transaction(() => sqlite.exec(INSTALL))();
  const noted = installed ? sqlite.prepare(`SELECT kind, id FROM ${TABLE}`).all() as { kind: Kind; id: string }[] : [];
  if (noted.length) sqlite.exec(`DELETE FROM ${TABLE}`);
  const whole = !installed || version !== dataVersion;
  dataVersion = version;
  const changes = { sessions: new Set(announced), projects: new Set<string>(), workspaces: new Set<string>() };
  announced.clear();
  if (whole) return 'all';
  for (const { kind, id } of noted) changes[`${kind}s`].add(id);
  return changes;
}
