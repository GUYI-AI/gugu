import Database from 'better-sqlite3';

// The upgrade precedes Drizzle, so the tables and columns present depend on the previous release.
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

function filterSessionMetadata(db: Database.Database, account: string, keep: Set<string>) {
  const has = (name: string) => db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(name);
  if (has('kv')) {
    // Copy session-keyed state and receipts. Unscoped work queues must never replay for every account.
    db.function('keep_key', (key: string, value: string) => {
      if (key.startsWith('native-personal-publication:')) {
        const publication = JSON.parse(value) as { sessionId: string; ownerUserId: string };
        return Number(publication.ownerUserId === account && keep.has(publication.sessionId));
      }
      if (key.startsWith('native-personal-input:') || key.startsWith('native-personal-turn:')) return Number(keep.has(JSON.parse(key.slice(key.indexOf(':') + 1))[0]));
      if (key === 'native-personal-publication-order' || key.startsWith('fork-capture-tombstone:')) return 1;
      const [, id] = /^(?:session[^:]*|native-prompt[^:]*|native-conversation-(?:inbox|activity|read)|view-state:session):([^:]+)/.exec(key) ?? [];
      return Number(keep.has(id));
    });
    db.exec('DELETE FROM kv WHERE NOT keep_key(key, value)');
  }
  // The palette and file indexes rebuild on boot without their version keys.
  db.exec(`DROP TABLE IF EXISTS search_index;
    DROP TABLE IF EXISTS workspace_file_index;
    DROP TABLE IF EXISTS workspace_file_index_meta;
    DROP TABLE IF EXISTS workspace_file_index_rows;`);
  if (has('automations')) {
    const scheduled = tablesWith(db, 'agent_session_id').includes('automations');
    db.exec(scheduled ? 'DELETE FROM automations WHERE NOT belongs(agent_session_id)' : 'DELETE FROM automations');
  }
  if (has('projects')) db.exec('DELETE FROM projects WHERE id NOT IN (SELECT project_id FROM sessions)');
  if (has('workspaces')) {
    const roots = tablesWith(db, 'repository_workspace_id').includes('projects')
      ? 'UNION SELECT repository_workspace_id FROM projects WHERE repository_workspace_id IS NOT NULL' : '';
    db.exec(`DELETE FROM workspaces WHERE id NOT IN
      (SELECT workspace_id FROM sessions WHERE workspace_id IS NOT NULL ${roots})`);
  }
  for (const table of ['usage_token_file_cache', 'editor_buffers', 'activity_coverage', 'app_secrets', 'provider_accounts']) {
    if (has(table)) db.exec(`DELETE FROM "${table}"`);
  }
  for (const table of messageTables(db)) db.prepare(`DELETE FROM "${table}" WHERE account_id <> ?`).run(account);
  if (has('im_messages_text')) db.exec('DELETE FROM im_messages_text WHERE rowid NOT IN (SELECT rowid FROM im_messages)');
}

/** Only edit an unpublished snapshot. VACUUM INTO includes committed WAL pages without copying a live WAL/SHM pair. */
export function copyAccountDatabase(source: Database.Database, path: string, ids: string[], account?: string) {
  source.prepare('VACUUM INTO ?').run(path);
  const copy = new Database(path, { fileMustExist: true });
  try {
    const keep = new Set(ids);
    copy.function('belongs', (id: string) => Number(keep.has(id)));
    copy.pragma('foreign_keys = ON');
    if (account) copy.exec(`DROP TRIGGER IF EXISTS session_turns_text_insert; DROP TRIGGER IF EXISTS session_turns_text_update;
      DROP TRIGGER IF EXISTS session_turns_text_delete;`);
    copy.transaction(() => {
      // Cascades handle messages, receipts and parent links. Usage, activity and sidecar search rows have no FK.
      if (account) copy.exec('DELETE FROM sessions WHERE NOT belongs(id)');
      for (const table of tablesWith(copy, 'session_id')) {
        if (!/^[a-z_]+$/.test(table)) throw new Error('Unexpected session table during upgrade');
        copy.exec(`DELETE FROM "${table}" WHERE NOT belongs(session_id)`);
      }
      if (account) filterSessionMetadata(copy, account, keep);
      if (account && copy.prepare('SELECT count(*) FROM sessions').pluck().get() !== ids.length) {
        throw new Error('Session count changed during account upgrade');
      }
    })();
    copy.exec('VACUUM');
  } finally { copy.close(); }
}
