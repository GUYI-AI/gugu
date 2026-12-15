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

function keepKey(key: string, value: string, account: string | undefined, keep: Set<string>) {
  if (key.startsWith('native-personal-publication:')) {
    const publication = JSON.parse(value) as { sessionId: string; ownerUserId: string };
    return publication.ownerUserId === account && keep.has(publication.sessionId);
  }
  if (key.startsWith('native-personal-input:') || key.startsWith('native-personal-turn:')) {
    const [id] = JSON.parse(key.slice(key.indexOf(':') + 1)) as string[];
    return keep.has(id);
  }
  if (key === 'native-personal-publication-order' || key.startsWith('fork-capture-tombstone:')) return true;
  const [, id] = /^(?:session[^:]*|native-prompt[^:]*|native-conversation-(?:inbox|activity|read)|view-state:session):([^:]+)/.exec(key) ?? [];
  return keep.has(id);
}

// Copy only attributable rows. Unscoped queues, secrets and caches stay in the original. The palette and workspace
// indexes rebuild on boot without their version keys. Session text search has a separate index with its own version.
function copyRows(source: Database.Database, dest: Database.Database, connections: boolean, account?: string) {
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
  if (has('kv')) copy('kv', connections ? "keep_key(key, value) OR key GLOB 'agent-home-upgrade:*'" : 'keep_key(key, value)');
  // The first account inherits the installed CLI connections. Copy their sealed values by reference only.
  if (connections && has('provider_accounts')) {
    copy('provider_accounts', "provider_id GLOB 'harness:*' OR provider_id = 'models:custom'");
    if (has('app_secrets')) copy('app_secrets', 'key IN (SELECT credential_ref FROM main.provider_accounts)');
  }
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
export function copyAccountDatabase(source: Database.Database, path: string, ids: string[], account?: string, connections = false) {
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
      copyRows(source, dest, connections, account);
      for (const item of schema) if (item.type !== 'table') dest.exec(item.sql);
      dest.pragma(`user_version = ${Number(source.pragma('user_version', { simple: true }))}`);
      if (account && dest.prepare('SELECT count(*) FROM main.sessions').pluck().get() !== ids.length) {
        throw new Error('Session count changed during account upgrade');
      }
    })();
  } finally { dest.close(); }
}
