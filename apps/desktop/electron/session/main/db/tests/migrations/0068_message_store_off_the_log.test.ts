import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { bundledMigrations, initializeDatabase } from '../../initialize';
import { createImMessageStore } from '../../../core/im-messages/store';

describe('0068 message store off the log', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  afterEach(() => fixture?.close());

  // An installed client opens the new build once: its cached messages, ranges and their view version stay as they were,
  // so nothing is read again; only the log cursor (its table) and what it said of my seat go.
  it('upgrades the previous build\'s store in place: rows, ranges and the view they are of stay, the cursor and the seat facts go', async () => {
    fixture = await openFixture('empty', { through: '0067_drop_im_message_claimed_revision' });
    const sql = fixture.sqlite;
    sql.exec(`
      INSERT INTO im_messages(account_id,id,chat_id,seq,created_at,content_type,content,is_whisper,to_user_ids,rest)
        VALUES ('a','m1','room',1,'2026-11-02T00:00:00Z','text','kept',0,'[]','{}'),
               ('a','m2','room',2,'2026-11-02T00:00:01Z','text','kept too',0,'[]','{}');
      INSERT INTO im_message_ranges(account_id,chat_id,thread_root_id,from_seq,to_seq,ev) VALUES ('a','room','',1,2,9);
      INSERT INTO im_message_chats(account_id,chat_id,source_chat_id,own_member,membership_revoked,membership_revision,chat_revision,archived,view_v)
        VALUES ('a','room',NULL,1,0,'5','5',1,3);
      INSERT INTO im_message_accounts(account_id,through_revision) VALUES ('a','42');
    `);
    const messages = sql.prepare('SELECT * FROM im_messages ORDER BY id').all();
    const ranges = sql.prepare('SELECT * FROM im_message_ranges').all();
    const chats = sql.prepare('SELECT * FROM im_message_chats').all() as Record<string, unknown>[];
    await initializeDatabase(sql);
    expect(sql.prepare('SELECT * FROM im_messages ORDER BY id').all()).toEqual(messages);
    expect(sql.prepare('SELECT * FROM im_message_ranges').all()).toEqual(ranges);
    expect(sql.prepare('SELECT * FROM im_message_chats').all()).toEqual(chats.map(({ account_id, chat_id, source_chat_id, view_v }) => ({ account_id, chat_id, source_chat_id, view_v })));
    expect(sql.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'im_message_accounts%'").all()).toEqual([]);
    // The store reads them as covered: an archived conversation keeps its history, and nothing is fetched again.
    const store = createImMessageStore(sql);
    expect(store.page('a', { chatId: 'room', beforeSeq: 3, limit: 2 })).toMatchObject({ covered: true, ev: 9 });
    expect(store.windows('a', ['room'], 10).map(row => row.id)).toEqual(['m1', 'm2']);
    // Once: a second start applies nothing.
    await initializeDatabase(sql);
    expect(sql.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(bundledMigrations().length);
  });
});
