import { expect, it } from 'vitest'
import { withContractDatabase } from './database'

it('lets the client read a closed DM seat (agent removal) without granting direct mutation of the retained membership', async () => {
  await withContractDatabase(async db => {
    await db.query('BEGIN')
    try {
      await db.query('SET LOCAL ROLE authenticated')
      await db.query('SELECT conversation_deleted_at FROM chat.active_members WHERE false')
      const result = await db.query(`SELECT has_column_privilege('authenticated','chat.chat_members','conversation_deleted_at','UPDATE') AS allowed`)
      expect(result.rows).toEqual([{allowed:false}])
    } finally { await db.query('ROLLBACK') }
  })
})
