import { openFixture } from '@tooling/utils/db'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations, bundledMigrations } from '../../initialize'
import { createImMessageStore } from '../../../core/im-messages/store'

vi.mock('@main/db/client', () => ({ db: {}, sqlite: {} }))

/**
 * 0061: coverage is as of the conversation's event number it was read at. Ranges stored before are as of none, so they
 * go (the next open reads them again); the messages stay. My agents' names get their own table, fenced like the rest.
 */
const MIGRATION = bundledMigrations().find(migration => migration.tag === '0062_message_event_numbers')

describe('0061 message event numbers', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>
  afterEach(() => fixture?.close())

  it('drops coverage read before event numbers, keeps the rows, and fences the new table on retirement', async () => {
    fixture = await openFixture('empty', { through: '0060_retired_message_accounts' })
    const sql = fixture.sqlite
    sql.prepare("INSERT INTO im_messages(account_id,id,chat_id,seq,created_at,content_type,content,is_whisper,to_user_ids,rest) VALUES('a','kept','chat',1,'2026-11-02T00:00:00Z','text','kept',0,'[]','{}')").run()
    sql.prepare("INSERT INTO im_message_ranges VALUES('a','chat','',1,1)").run()
    expect(MIGRATION).toBeDefined()
    applyMigrations(sql, [MIGRATION!])
    expect(sql.prepare('SELECT * FROM im_message_ranges').all()).toEqual([])
    expect(sql.prepare('SELECT id FROM im_messages').all()).toEqual([{ id: 'kept' }])
    expect(createImMessageStore(sql).page('a', { chatId: 'chat', beforeSeq: 2, limit: 1 })).toMatchObject({ covered: false, ev: null })
    sql.prepare("INSERT INTO im_message_retired_accounts VALUES('gone')").run()
    expect(() => sql.prepare("INSERT INTO im_message_ranges VALUES('gone','chat','',1,1,1)").run()).toThrow('im_account_retired')
    expect(() => sql.prepare("INSERT INTO im_message_overlays VALUES('gone','chat','m','{}')").run()).toThrow('im_account_retired')
  })
})
