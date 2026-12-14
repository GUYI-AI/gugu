import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { prepareFoldReceipts } from '../../../core/sessions/native-prompt-receipt-keys';
import { initializeDatabase } from '../../initialize';

describe('0071 session prompt receipts', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  afterEach(() => fixture?.close());

  // The previous build kept receipts as kv keys `<prefix><session>:<key>`; a deleted session's stayed forever.
  it('moves receipts of existing sessions into the table, drops those of deleted sessions, and leaves other kv keys', async () => {
    fixture = await openFixture('empty', { through: '0070_message_store_off_the_log' });
    const sql = fixture.sqlite;
    sql.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/p');
      INSERT INTO sessions (id, project_id) VALUES ('live', 'p');
      INSERT INTO kv (key, value) VALUES
        ('native-prompt:live:d1', '{"text":"hello"}'),
        ('native-prompt-turn:live:d1', '[{"turn":"t1","opened":true}]'),
        ('native-prompt-turn-id:live:msg:with:colons', '{"turn":"t1","opened":true}'),
        ('session-context-sent:live:provider-1', 'digest-1'),
        ('native-prompt:gone:d2', '{"text":"orphan"}'),
        ('native-prompt-turn-id:gone:m1', '{"turn":"t9"}'),
        ('session-archival:live', '1'),
        ('native-personal-turn:["live","r1"]', '{}');
    `);
    await initializeDatabase(sql);
    expect(sql.prepare('SELECT session_id, kind, key, value FROM session_prompt_receipts ORDER BY kind, key').all()).toEqual([
      { session_id: 'live', kind: 'context-sent', key: 'provider-1', value: 'digest-1' },
      { session_id: 'live', kind: 'prompt', key: 'd1', value: '{"text":"hello"}' },
      { session_id: 'live', kind: 'turn-id', key: 'msg:with:colons', value: '{"turn":"t1","opened":true}' },
      { session_id: 'live', kind: 'turns', key: 'd1', value: '[{"turn":"t1","opened":true}]' },
    ]);
    // Only the receipt keys leave kv (initialization adds its own version keys alongside).
    expect(sql.prepare("SELECT key FROM kv WHERE key NOT LIKE '%_version' ORDER BY key").all()).toEqual([
      { key: 'native-personal-turn:["live","r1"]' },
      { key: 'session-archival:live' },
    ]);
    // A worker opening after migration must see the receipts now missing from kv, including a native ID with colons.
    const reader = new Database(sql.name, { readonly: true, fileMustExist: true });
    try {
      const receipts = prepareFoldReceipts(reader);
      const live = receipts('live');
      expect(live.hostPrompts('d1')).toEqual({ text: 'hello' });
      expect(live.promptTurns.byReceipt('d1')).toEqual([{ turn: 't1', opened: true }]);
      expect(live.promptTurns.byNativeId('msg:with:colons')).toEqual({ turn: 't1', opened: true });
      expect(receipts('gone').hostPrompts('d1')).toBeUndefined();
      sql.prepare("DELETE FROM sessions WHERE id = 'live'").run();
      expect(live.hostPrompts('d1')).toBeUndefined();
      expect(live.promptTurns.byReceipt('d1')).toEqual([]);
      expect(live.promptTurns.byNativeId('msg:with:colons')).toBeUndefined();
    } finally { reader.close(); }
    expect(sql.prepare('SELECT count(*) AS n FROM session_prompt_receipts').get()).toEqual({ n: 0 });
  });
  // A failed version switch runs the previous build on the upgraded database (0043 @@@rollback-title): it writes receipts
  // as kv keys again, and deletes sessions without touching them. The next start adopts what belongs to a session.
  it('adopts receipts a previous build wrote after a rollback; a session deleted meanwhile leaves none behind', async () => {
    fixture = await openFixture('empty', { through: '0070_message_store_off_the_log' });
    const sql = fixture.sqlite;
    sql.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/p');
      INSERT INTO sessions (id, project_id) VALUES ('live', 'p'), ('deleted-on-old-build', 'p');
      INSERT INTO kv (key, value) VALUES ('native-prompt:live:d1', '{"text":"before"}'),
        ('native-prompt:live:d2', 'null'),
        ('native-prompt:live:d3', '{"text":"same"}'),
        ('native-prompt-turn:live:d1', '[{"turn":"t7","opened":true}]'),
        ('session-context-sent:live:provider-1', 'digest-before');
    `);
    await initializeDatabase(sql);
    // The previous build runs: a newer receipt for 'live', one for a session it then permanently deletes.
    sql.exec(`
      INSERT INTO kv (key, value) VALUES ('native-prompt:live:d1', '{"text":"after rollback"}'),
        ('native-prompt:live:d2', '{"text":"known later"}'),
        ('native-prompt:live:d3', '"same"'),
        ('native-prompt-turn:live:d1', '[{"turn":"t8","opened":true}]'),
        ('session-context-sent:live:provider-1', 'digest-after'),
        ('native-prompt-turn-id:deleted-on-old-build:m1', '{}');
      DELETE FROM sessions WHERE id = 'deleted-on-old-build';
    `);
    await initializeDatabase(sql);
    // Kept by the rules this build keeps them by: two different originals of one digest are unknown (❌ the later one on
    // both turns), unknown stays unknown, the same original (an older build's bare words) stays; the turns of one prompt
    // are both lists, first kept first (❌ [t8] alone folds two turns' replies into one); the context last sent is an
    // assignment, the later write.
    expect(sql.prepare('SELECT kind, key, value FROM session_prompt_receipts ORDER BY kind, key').all()).toEqual([
      { kind: 'context-sent', key: 'provider-1', value: 'digest-after' },
      { kind: 'prompt', key: 'd1', value: 'null' },
      { kind: 'prompt', key: 'd2', value: 'null' },
      { kind: 'prompt', key: 'd3', value: '{"text":"same"}' },
      { kind: 'turns', key: 'd1', value: '[{"turn":"t7","opened":true},{"turn":"t8","opened":true}]' },
    ]);
    expect(sql.prepare("SELECT count(*) AS n FROM kv WHERE key >= 'native-prompt' AND key < 'native-promptz'").get()).toEqual({ n: 0 });
    // A start with nothing to adopt leaves kv as it is.
    const kv = sql.prepare('SELECT key, value FROM kv ORDER BY key').all();
    await initializeDatabase(sql);
    expect(sql.prepare('SELECT key, value FROM kv ORDER BY key').all()).toEqual(kv);
  });
});
