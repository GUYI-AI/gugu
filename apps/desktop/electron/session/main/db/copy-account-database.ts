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

function keepKey(key: string, value: string, account: string | undefined, keep: Set<string>, merging = false) {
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
  // The workspace is keyed by its account (`workspace:<account>/<node>`): the account takes its own rows only — another
  // account's would sit under a key it never reads. A session's node goes with the session; a merge keeps the account's
  // own other nodes.
  const workspace = /^view-state:workspace:([^/]+)\/(.*)$/.exec(key);
  if (workspace) {
    const [, owner, node] = workspace;
    if (owner !== account) return false;
    const [, sessionNode] = /^sessions\/([^/]+)$/.exec(node) ?? [];
    return sessionNode ? keep.has(sessionNode) : !merging;
  }
  // The rest of the view state, stored before the workspace, was the one this device showed: each account takes a copy (a
  // session's rows, `session:<id>`, `session:<id>:tabs`, go with the session); the renderer moves it into the account's
  // workspace at its next start. A merge keeps what the account already has.
  if (key.startsWith('view-state:') && !key.startsWith('view-state:session:')) return !merging;
  const [, id] = /^(?:session[^:]*|native-prompt[^:]*|native-conversation-(?:inbox|activity|read)|view-state:session):([^:]+)/.exec(key) ?? [];
  return keep.has(id);
}

// Copy only attributable rows. Unscoped queues and caches stay in the original; connections and keys, which say no
// account either, go to the one that ran last (`last`). The palette and workspace indexes rebuild on boot without their
// version keys. Session text search has a separate index with its own version.
function copyRows(source: Database.Database, dest: Database.Database, account?: string, last = false) {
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
  for (const table of ['__drizzle_migrations', 'app_settings', ...last ? ['provider_accounts', 'app_secrets'] : []]) if (has(table)) copy(table, '1');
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
export function copyAccountDatabase(source: Database.Database, path: string, ids: string[], account?: string, last?: boolean) {
  const dest = new Database(path);
  try {
    const keep = new Set(ids);
    dest.function('belongs', (id: string) => Number(keep.has(id)));
    dest.function('current_account', () => account ?? null);
    dest.function('keep_key', (key: string, value: string) => Number(keepKey(key, value, account, keep)));
    dest.pragma('auto_vacuum = INCREMENTAL');
    dest.pragma('foreign_keys = OFF');
    dest.prepare('ATTACH DATABASE ? AS legacy').run(source.name);
    const schema = source.prepare(`SELECT s.type, s.sql FROM sqlite_schema s JOIN pragma_table_list t ON t.name = s.tbl_name
      WHERE t.schema = 'main' AND t.type <> 'shadow' AND s.sql IS NOT NULL AND s.name NOT GLOB 'sqlite_*'
      ORDER BY s.rowid`).all() as { type: string; sql: string }[];
    dest.transaction(() => {
      for (const item of schema) if (item.type === 'table') dest.exec(item.sql);
      copyRows(source, dest, account, last);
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
    dest.function('keep_key', (key: string, value: string) => Number(keepKey(key, value, account, keep, true)));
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
