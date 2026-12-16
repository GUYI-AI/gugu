import Database from 'better-sqlite3';

// Before Drizzle runs, the tables and columns present depend on the previous release.
function tablesWith(db: Database.Database, column: string): string[] {
  return db.prepare(`SELECT t.name FROM pragma_table_list t
    WHERE t.schema = 'main' AND t.type = 'table'
      AND EXISTS (SELECT 1 FROM pragma_table_info(t.name) c WHERE c.name = ?)`).pluck().all(column) as string[];
}

function messageTables(db: Database.Database) {
  return tablesWith(db, 'account_id').filter(name => /^im_[a-z_]+$/.test(name));
}

export function messageAccounts(db: Database.Database): string[] {
  return messageTables(db).flatMap(name => db.prepare(`SELECT DISTINCT account_id FROM "${name}"`).pluck().all() as string[]);
}

/** The account segment of view-state rows that belong to the device rather than an account (viewStateTable DEVICE). */
const DEVICE_VIEW_STATE = '@device';

/** What an account holds in the shared store: its sessions, the chats it has messages or marks of, its sessions' projects. */
interface Owned { sessions: Set<string>; chats: Set<string>; projects: Set<string> }

/** What `account` holds in `source`, given the sessions it takes. */
function ownedBy(source: Database.Database, account: string | undefined, sessions: Iterable<string>): Owned {
  const owned: Owned = { sessions: new Set(sessions), chats: new Set(), projects: new Set() };
  if (!account) return owned;
  for (const name of messageTables(source).filter(name => tablesWith(source, 'chat_id').includes(name))) {
    for (const id of source.prepare(`SELECT DISTINCT chat_id FROM "${name}" WHERE account_id = ?`).pluck().all(account) as string[]) owned.chats.add(id);
  }
  if (tablesWith(source, 'project_id').includes('sessions')) {
    const projects = source.prepare('SELECT DISTINCT project_id FROM sessions WHERE id IN (SELECT value FROM json_each(?))')
      .pluck().all(JSON.stringify([...owned.sessions])) as (string | null)[];
    for (const id of projects) if (id !== null) owned.projects.add(id);
  }
  return owned;
}

/** A layout row the split may have left behind: every view-state key but a session's, which always went with it. */
const layoutKey = (key: string) => key.startsWith('view-state:') && !key.startsWith('view-state:session:');

// @@@split-layout - Layout rows (view-state) go by what they name. A row of a session, chat or project goes to the account
// that holds it (a chat both accounts are in, to both); one nobody holds stays behind. A row named for an account goes
// to that account. Every other row (sidebar, navigation, the device's widths, a key no model knows yet) was the one
// layout this device showed, to whichever account was signed in: each account takes a copy. A merge keeps the layout the
// account already has, and takes only its merged sessions' rows.
function keepLayout(key: string, account: string | undefined, owned: Owned, merging: boolean): boolean {
  // A project row is `projectRoot:<id>` since migration 0063, `project:<id>` in a store from before it.
  const [, kind, id] = /^view-state:(session|chat|project(?:Root)?):([^:]+)/.exec(key) ?? [];
  if (kind === 'session') return owned.sessions.has(id);
  if (merging) return false;
  if (kind) return (kind === 'chat' ? owned.chats : owned.projects).has(id);
  const named = /^view-state:view:([^/]*)\//.exec(key)?.[1];
  return named === undefined || named === account || named === DEVICE_VIEW_STATE;
}

function keepKey(key: string, value: string, account: string | undefined, owned: Owned, merging = false) {
  const keep = owned.sessions;
  if (key.startsWith('native-personal-publication:')) {
    const publication = JSON.parse(value) as { sessionId: string; ownerUserId: string };
    return publication.ownerUserId === account && keep.has(publication.sessionId);
  }
  if (key.startsWith('native-personal-input:') || key.startsWith('native-personal-turn:')) {
    const [id] = JSON.parse(key.slice(key.indexOf(':') + 1)) as string[];
    return keep.has(id);
  }
  // Machine-wide keys go with a fresh copy; a merge keeps the ones the account already has.
  if (key === 'native-personal-publication-order' || key.startsWith('fork-capture-tombstone:')) return !merging;
  if (key.startsWith('view-state:')) return keepLayout(key, account, owned, merging);
  const [, id] = /^(?:session[^:]*|native-prompt[^:]*|native-conversation-(?:inbox|activity|read)):([^:]+)/.exec(key) ?? [];
  return keep.has(id);
}

// Copy only attributable rows. Unscoped queues, secrets and caches stay in the original. The palette and workspace
// indexes rebuild on boot without their version keys. Session text search has a separate index with its own version.
function copyRows(source: Database.Database, dest: Database.Database, account?: string) {
  const has = (name: string) => source.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
  function copy(name: string, condition: string) {
    if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected session table during upgrade');
    dest.exec(`INSERT INTO main."${name}" SELECT * FROM legacy."${name}" WHERE ${condition}`);
  }
  for (const table of tablesWith(source, 'session_id')) copy(table, 'belongs(session_id)');
  if (!account) {
    if (has('turn_text')) dest.exec("INSERT INTO turn_text(turn_text) VALUES ('rebuild')");
    return;
  }
  copy('sessions', 'belongs(id)');
  for (const table of messageTables(source)) copy(table, 'account_id = current_account()');
  if (has('kv')) copy('kv', 'keep_key(key, value)');
  for (const table of ['__drizzle_migrations', 'app_settings']) if (has(table)) copy(table, '1');
  if (has('projects')) {
    copy('projects', 'id IN (SELECT project_id FROM main.sessions)');
    for (const name of ['project_remotes', 'project_settings']) if (has(name)) copy(name, 'project_id IN (SELECT id FROM main.projects)');
    if (has('workspaces')) {
      const roots = tablesWith(source, 'repository_workspace_id').includes('projects')
        ? 'UNION SELECT repository_workspace_id FROM main.projects' : '';
      copy('workspaces', `id IN (SELECT workspace_id FROM main.sessions ${roots})`);
    }
  }
  if (tablesWith(source, 'agent_session_id').includes('automations')) {
    copy('automations', 'belongs(agent_session_id)');
    copy('automation_runs', 'automation_id IN (SELECT id FROM main.automations)');
  }
  // A parent, project or schedule can belong to a different account. Keep each nullable link only if its target came along.
  for (const name of ['sessions', 'projects', 'workspaces', 'automations']) {
    const links = source.pragma(`foreign_key_list(${name})`) as { from: string; table: string; on_delete: string }[];
    for (const { from, table, on_delete } of links) {
      if (on_delete !== 'SET NULL') continue;
      if (![from, table].every(id => /^[a-z_]+$/.test(id))) throw new Error('Unexpected session reference during upgrade');
      dest.exec(`UPDATE main."${name}" SET "${from}" = NULL WHERE "${from}" NOT IN (SELECT id FROM main."${table}")`);
    }
  }
}

/** @@@account-snapshot - Read the shared SQLite store including committed WAL pages, and build a fresh file.
 * Recreate indexes and triggers after loading rows so the copy never fires activity, publication or indexing hooks. */
export function copyAccountDatabase(source: Database.Database, path: string, ids: string[], account?: string) {
  const dest = new Database(path);
  try {
    const keep = new Set(ids);
    dest.function('belongs', (id: string) => Number(keep.has(id)));
    dest.function('current_account', () => account ?? null);
    const owned = ownedBy(source, account, ids);
    dest.function('keep_key', (key: string, value: string) => Number(keepKey(key, value, account, owned)));
    dest.pragma('auto_vacuum = INCREMENTAL');
    dest.pragma('foreign_keys = OFF');
    dest.prepare('ATTACH DATABASE ? AS legacy').run(source.name);
    const schema = source.prepare(`SELECT s.type, s.sql FROM sqlite_schema s JOIN pragma_table_list t ON t.name = s.tbl_name
      WHERE t.schema = 'main' AND t.type <> 'shadow' AND s.sql IS NOT NULL AND s.name NOT GLOB 'sqlite_*'
      ORDER BY s.rowid`).all() as { type: string; sql: string }[];
    dest.transaction(() => {
      for (const item of schema) if (item.type === 'table') dest.exec(item.sql);
      copyRows(source, dest, account);
      for (const item of schema) if (item.type !== 'table') dest.exec(item.sql);
      dest.pragma(`user_version = ${Number(source.pragma('user_version', { simple: true }))}`);
      if (account && dest.prepare('SELECT count(*) FROM main.sessions').pluck().get() !== ids.length) {
        throw new Error('Session count changed during account upgrade');
      }
    })();
  } finally { dest.close(); }
}

function integerKey(db: Database.Database, schema: string, table: string): string | undefined {
  const keys = db.prepare('SELECT name, type FROM pragma_table_info(?, ?) WHERE pk > 0').all(table, schema) as { name: string; type: string }[];
  return keys.length === 1 && keys[0].type.toUpperCase() === 'INTEGER' ? keys[0].name : undefined;
}

const columnsOf = (db: Database.Database, schema: string, table: string) =>
  db.prepare('SELECT name FROM pragma_table_info(?, ?) ORDER BY cid').pluck().all(table, schema) as string[];
const remapped: Record<string, string> = { project_id: 'project_of', workspace_id: 'workspace_of', repository_workspace_id: 'workspace_of' };

/** One table's rows of the merged sessions, with project and workspace ids remapped and integer keys moved by `offsets`. */
function mergeRows(dest: Database.Database, source: Database.Database, offsets: Map<string, number>, name: string, condition: string) {
  if (!/^[a-z_]+$/.test(name)) throw new Error('Unexpected session table during merge');
  const names = columnsOf(dest, 'legacy', name);
  const kept = columnsOf(dest, 'main', name);
  // A leftover table the account no longer has (a finished migration's) may come along only empty.
  if (!kept.length && !dest.prepare(`SELECT 1 FROM legacy."${name}" WHERE ${condition}`).get()) return;
  if (names.join() !== kept.join()) throw new Error(`Session table ${name} differs between the databases being merged`);
  const key = integerKey(dest, 'legacy', name);
  const links = new Map((source.pragma(`foreign_key_list(${name})`) as { from: string; table: string }[])
    .filter(link => integerKey(dest, 'legacy', link.table)).map(link => [link.from, link.table]));
  const values = names.map(column => {
    const moved = column === key ? name : links.get(column);
    if (moved) return `"${column}" + ${offsets.get(moved) ?? 0}`;
    return remapped[column] ? `${remapped[column]}("${column}")` : `"${column}"`;
  });
  dest.exec(`INSERT INTO main."${name}" (${names.map(column => `"${column}"`).join()}) SELECT ${values.join()} FROM legacy."${name}" WHERE ${condition}`);
}

/** Map each root row onto the account's match (`kept`), or mark it new when the account has none. */
function matchRows(rows: { id: string; kept: string | null }[], kind: string, map: Map<string, string>, added: Set<string>) {
  for (const row of rows) {
    map.set(row.id, row.kept ?? row.id);
    if (!row.kept) added.add(`${kind}:${row.id}`);
  }
}

/** @@@account-merge - Add the sessions of `source` that the account database at `path` lacks, with everything attributed
 * to them, in one transaction that throws on any conflict. A project or workspace the account already has (same id, path
 * or key) is reused, and the merged rows point at it. Integer keys (event and queue sequences) move past the account's
 * own, and references to them move along. Triggers are off for the copy, as in a fresh copy. Both files must be at the
 * same schema: each copied table is compared column by column, and one the account lacks may hold none of their rows.
 * Returns the merged session ids. */
export function mergeAccountSessions(source: Database.Database, path: string, account: string): string[] {
  const dest = new Database(path, { fileMustExist: true });
  try {
    dest.pragma('foreign_keys = OFF');
    dest.prepare('ATTACH DATABASE ? AS legacy').run(source.name);
    const all = <T>(sql: string, ...args: unknown[]) => dest.prepare(sql).all(...args) as T[];
    const has = (name: string) => source.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
    const ids = dest.prepare('SELECT id FROM legacy.sessions WHERE id NOT IN (SELECT id FROM main.sessions)').pluck().all() as string[];
    if (!ids.length) return ids;
    const keep = new Set(ids);
    const projects = new Map<string, string>(), workspaces = new Map<string, string>(), offsets = new Map<string, number>();
    // Rows the account has none of; every other project or workspace maps onto the account's own (an id match wins).
    const added = new Set<string>();
    dest.function('belongs', (id: string) => Number(keep.has(id)));
    const owned: Owned = { sessions: keep, chats: new Set(), projects: new Set() };
    dest.function('keep_key', (key: string, value: string) => Number(keepKey(key, value, account, owned, true)));
    dest.function('new_project', (id: string) => Number(added.has('project:' + id)));
    dest.function('new_workspace', (id: string) => Number(added.has('workspace:' + id)));
    dest.function('project_of', (id: string | null) => id === null ? null : projects.get(id) ?? id);
    dest.function('workspace_of', (id: string | null) => id === null ? null : workspaces.get(id) ?? id);
    const copy = (name: string, condition: string) => mergeRows(dest, source, offsets, name, condition);
    const sessionTables = tablesWith(source, 'session_id').filter(name => name !== 'sessions');
    const triggers = all<{ name: string; sql: string }>("SELECT name, sql FROM main.sqlite_schema WHERE type = 'trigger'");
    const brokenBefore = (dest.pragma('foreign_key_check') as unknown[]).length;
    dest.transaction(() => {
      for (const { name } of triggers) dest.exec(`DROP TRIGGER main."${name}"`);
      for (const table of [...sessionTables, 'automation_runs']) {
        const key = has(table) && integerKey(dest, 'main', table);
        if (key) offsets.set(table, Number(dest.prepare(`SELECT coalesce(max("${key}"), 0) FROM main."${table}"`).pluck().get()));
      }
      const used = 'SELECT project_id FROM legacy.sessions WHERE belongs(id)';
      matchRows(all(`SELECT l.id, m.id AS kept FROM legacy.projects l
        LEFT JOIN main.projects m ON m.id = l.id OR m.path = l.path WHERE l.id IN (${used}) ORDER BY m.id = l.id`), 'project', projects, added);
      if (has('workspaces')) {
        matchRows(all(`SELECT l.id, m.id AS kept FROM legacy.workspaces l
          LEFT JOIN main.workspaces m ON m.id = l.id OR (l.key IS NOT NULL AND m.key = l.key)
          WHERE l.id IN (SELECT workspace_id FROM legacy.sessions WHERE belongs(id)
            UNION SELECT repository_workspace_id FROM legacy.projects WHERE new_project(id)) ORDER BY m.id = l.id`), 'workspace', workspaces, added);
        copy('workspaces', 'new_workspace(id)');
      }
      copy('projects', 'new_project(id)');
      for (const name of ['project_remotes', 'project_settings']) if (has(name)) copy(name, 'new_project(project_id)');
      if (has('automations')) {
        copy('automations', 'belongs(agent_session_id)');
        copy('automation_runs', 'automation_id IN (SELECT id FROM legacy.automations WHERE belongs(agent_session_id))');
      }
      copy('sessions', 'belongs(id)');
      for (const table of sessionTables) copy(table, 'belongs(session_id)');
      if (has('kv')) copy('kv', 'keep_key(key, value)');
      for (const { sql } of triggers) dest.exec(sql);
      if (dest.prepare('SELECT count(*) FROM main.sessions WHERE belongs(id)').pluck().get() !== ids.length) {
        throw new Error('Session count changed during account merge');
      }
      const broken = (dest.pragma('foreign_key_check') as unknown[]).length - brokenBefore;
      if (broken > 0) throw new Error(`Account merge left ${broken} broken references`);
    })();
    return ids;
  } finally { dest.close(); }
}

/** Set in an account's database once its layout came back from the split's backup, so it comes back only once. */
const LAYOUT_RESTORED = 'session-upgrade-layout-restored';

/** @@@split-layout-restore - Splits before @@@split-layout left every layout row but a session's in the backup. Bring
 * back once the ones the split gives `account`, by the same `keepKey`, without overwriting a key it has written since.
 * Only for an account the split carried. */
export function restoreAccountLayout(source: Database.Database, path: string, account: string): number {
  const dest = new Database(path, { fileMustExist: true });
  try {
    dest.prepare('ATTACH DATABASE ? AS legacy').run(source.name);
    const owned = ownedBy(source, account, dest.prepare('SELECT id FROM main.sessions').pluck().all() as string[]);
    dest.function('keep_key', (key: string, value: string) => Number(layoutKey(key) && keepKey(key, value, account, owned)));
    return dest.transaction(() => {
      if (dest.prepare('SELECT 1 FROM main.kv WHERE key = ?').get(LAYOUT_RESTORED)) return 0;
      const { changes } = dest.prepare('INSERT OR IGNORE INTO main.kv (key, value) SELECT key, value FROM legacy.kv WHERE keep_key(key, value)').run();
      dest.prepare("INSERT INTO main.kv (key, value) VALUES (?, '1')").run(LAYOUT_RESTORED);
      return changes;
    })();
  } finally { dest.close(); }
}
