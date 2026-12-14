import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { openedBatch } from '../../../apps/desktop/src/lib/conversationReads'
import { readMyList, readRosters } from '../../../apps/desktop/src/lib/sync/listAnswers'
import { readUserEvent } from '../../../apps/desktop/src/lib/sync/listEvents'
import { withContractDatabase } from './database'

type Database = Parameters<Parameters<typeof withContractDatabase>[0]>[0]

async function asUser(db: Database, id: string) {
  await db.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: id, role: 'authenticated' })])
  await db.query('SET LOCAL ROLE authenticated')
}

function inGroup(check: (db: Database, group: string, owner: string, peer: string, outsider: string) => Promise<void>) {
  return withContractDatabase(async db => {
    const group = randomUUID(), owner = randomUUID(), peer = randomUUID(), outsider = randomUUID()
    const users = [owner, peer, outsider]
    await db.query('BEGIN')
    try {
      await db.query("INSERT INTO auth.users(id,email) SELECT id::uuid,id||'@fixture.invalid' FROM unnest($1::text[]) id", [users])
      await db.query(`INSERT INTO identity.users(id,type,display_name) SELECT id,'human','sample' FROM unnest($1::text[]) id
        ON CONFLICT (id) DO UPDATE SET display_name=excluded.display_name`, [users])
      await db.query("INSERT INTO chat.chats(id,kind,name,creator_user_id) VALUES ($1,'group','example',$2)", [group, owner])
      await db.query("INSERT INTO chat.chat_members(chat_id,user_id,role) VALUES ($1,$2,'owner'),($1,$3,'member')", [group, owner, peer])
      // Flush the actual deferred broadcasts in this transaction without committing the fixture.
      await db.query('SET CONSTRAINTS ALL IMMEDIATE')
      await check(db, group, owner, peer, outsider)
    } finally { await db.query('ROLLBACK') }
  })
}

it('delivers both joined and row with the entire versioned my_list row the viewer can read', () =>
  inGroup(async (db, group, owner, peer) => {
    for (const event of ['list', 'row']) {
      if (event === 'row') {
        await db.query('SET CONSTRAINTS ALL DEFERRED')
        const id = randomUUID()
        await db.query("INSERT INTO chat.messages(id,chat_id,sender_user_id,content) VALUES ($1,$2,$3,'hidden')", [id, group, peer])
        await db.query('UPDATE chat.messages SET deleted_for_user_ids=$2::jsonb WHERE id=$1', [id, JSON.stringify([owner])])
        await db.query('SET CONSTRAINTS ALL IMMEDIATE')
      }
      const { rows } = await db.query<{ payload: { row: unknown } }>(`SELECT payload FROM realtime.messages
        WHERE topic=$1 AND event=$2 AND payload->>'chat_id'=$3`, ['user:' + owner, event, group])
      await asUser(db, owner)
      const answer = (await db.query<{ data: { rows: unknown[] } }>('SELECT chat.my_list(p_chat_ids => ARRAY[$1]) AS data', [group])).rows[0]!.data
      const [row] = readMyList(answer).rows
      expect(row).toMatchObject({ id: group, list_v: expect.stringMatching(/^\d+$/), seat: { role: 'owner', settings_version: 0 } })
      expect(rows, event).toHaveLength(1)
      const payload = rows[0]!.payload
      if (event === 'list') expect(payload).toMatchObject({ kind: 'joined' })
      expect(payload.row).toEqual(answer.rows[0])
      expect(readUserEvent(event, payload, owner).changes).toEqual([{ kind: 'row', row }])
      await db.query('RESET ROLE')
    }
  }))

it('reads the same message through my_list and open_chat, none through sync_since, and the same roster through list_rosters', () =>
  inGroup(async (db, group, owner, peer) => {
    const id = randomUUID()
    await db.query("INSERT INTO chat.messages(id,chat_id,sender_user_id,content) VALUES ($1,$2,$3,'hello')", [id, group, peer])
    await asUser(db, owner)
    const list = readMyList((await db.query('SELECT chat.my_list() AS data')).rows[0]!.data)
    expect(list.rows).toMatchObject([{ id: group, latest_seq: 1, preview: { id, seq: 1 } }])
    const since = async (cursor: string) => (await db.query(
      'SELECT chat.sync_since(p_after_revision => $1, p_limit => 100) AS data', [cursor])).rows[0]!.data
    // gugu-supabase #664: a message reaches its members on the conversation's channel only, not on the account log.
    const { operations } = await since('0') as { operations: Array<{ event: string; payload: { chat_id?: string } }> }
    const gone = ['message_created', 'message_deleted', 'member_read_changed', 'delivery_changed', 'reaction_changed']
    expect(operations.filter(op => op.payload.chat_id === group && gone.includes(op.event))).toEqual([])
    expect(await since(list.revision)).toEqual({ has_more: false, operations: [] })
    const roster = readRosters((await db.query('SELECT chat.list_rosters(p_chat_ids => ARRAY[$1]) AS data', [group])).rows[0]!.data)
    expect(roster.rooms).toMatchObject([{ chat_id: group, v: expect.any(Number) }])
    expect(roster.unnamed).toEqual([])
    expect(roster.rooms[0]!.seats.map(seat => seat.user_id).sort()).toEqual([owner, peer].sort())
    const answer = (await db.query(`SELECT chat.open_chat(p_chat_id => $1, p_tail_seq => 0, p_ranges => '[]') AS data`, [group])).rows[0]!.data
    expect(answer).toMatchObject({ changed: [], latest: [{ id, seq: 1, sender_user_id: peer, content: 'hello' }] })
    expect(openedBatch(group, owner, answer, []).opened).toMatchObject({
      latestSeq: 1, room: { roster: roster.rooms[0]!.v }, reads: { [owner]: 0 },
    })
  }))

it('omits non-member rooms from list, roster and changes and denies opening them', () =>
  inGroup(async (db, group, _owner, _peer, outsider) => {
    await asUser(db, outsider)
    const { rows } = await db.query(`SELECT
      chat.my_list(p_chat_ids => ARRAY[$1])::jsonb->'rows' = '[]'::jsonb AS empty_list,
      chat.list_rosters(p_chat_ids => ARRAY[$1])->'rooms' = '[]'::jsonb AS empty_roster,
      NOT EXISTS (SELECT FROM jsonb_array_elements(chat.sync_since(p_after_revision => 0,p_limit => 100)->'operations') op
        WHERE op->'payload'->>'chat_id'=$1) AS no_changes`, [group])
    expect(rows).toEqual([{ empty_list: true, empty_roster: true, no_changes: true }])
    const code = await db.query("SELECT chat.open_chat(p_chat_id => $1, p_tail_seq => 0, p_ranges => '[]')", [group])
      .then(() => null, error => error.code)
    expect(code).toBe('42501')
  }))

it.each(['chat.my_list()', 'chat.list_rosters(ARRAY[]::text[])', 'chat.sync_since(0, 1)', "chat.open_chat('sample',0,'[]')"])(
  'denies anonymous execution of %s', query => withContractDatabase(async db => {
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL ROLE anon')
      expect(await db.query('SELECT ' + query).then(() => null, error => error.code)).toBe('42501')
    } finally { await db.query('ROLLBACK') }
  }))
