import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { messageItemFromRow } from '@gugu/core/cloud/messageItem';
import { bundledMigrations, initializeDatabase } from '../../initialize';
import { createImMessageStore } from '../../../core/im-messages/store';

describe('0071 message cache for wakes', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  afterEach(() => fixture?.close());

  // A message row now carries the agents it wakes; rows stored before have none and nothing sends them again. The cache
  // goes once; tombstones, the view version and my agents' names stay, so a deleted message stays deleted.
  it('drops the cached messages and their coverage once; tombstones and the view stay', async () => {
    fixture = await openFixture('empty', { through: '0070_message_store_off_the_log' });
    const sql = fixture.sqlite;
    sql.exec(`
      INSERT INTO im_messages(account_id,id,chat_id,seq,created_at,content_type,content,is_whisper,to_user_ids,rest)
        VALUES ('a','old','room',1,'2026-11-02T00:00:00Z','text','old',0,'[]','{}');
      INSERT INTO im_message_ranges(account_id,chat_id,thread_root_id,from_seq,to_seq,ev) VALUES ('a','room','',1,1,4);
      INSERT INTO im_message_tombstones(account_id,chat_id,message_id) VALUES ('a','room','deleted');
      INSERT INTO im_message_chats(account_id,chat_id,source_chat_id,view_v) VALUES ('a','room',NULL,3);
    `);
    await initializeDatabase(sql);
    expect(sql.prepare('SELECT * FROM im_messages').all()).toEqual([]);
    expect(sql.prepare('SELECT * FROM im_message_ranges').all()).toEqual([]);
    expect(sql.prepare('SELECT message_id FROM im_message_tombstones').all()).toEqual([{ message_id: 'deleted' }]);
    expect(sql.prepare('SELECT view_v FROM im_message_chats').all()).toEqual([{ view_v: 3 }]);
    const row = (id: string, seq: number, wakes?: string[]) => ({ ...messageItemFromRow({ id, chat_id: 'room', seq, sender_user_id: 'a',
      content_type: 'text', content: id, created_at: '2026-12-13T00:00:00Z', ...(wakes ? { wakes } : {}) }, 'a')!, local_send_state: undefined });
    const store = createImMessageStore(sql);
    store.ingest('a', { writes: [{ type: 'put', message: row('deleted', 2) }, { type: 'put', message: row('next', 3, ['agent-1']) }] });
    expect(store.windows('a', ['room'], 10).map(message => [message.id, message.wakes])).toEqual([['next', ['agent-1']]]);
    await initializeDatabase(sql);
    expect(sql.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(bundledMigrations().length);
  });
});
