import Database from 'better-sqlite3'
import { appendFileSync, mkdirSync, mkdtempSync, truncateSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { workBuddyConversation, workBuddySessions } from '../../../../external-import/workbuddy'
import { thisMachine } from '../environment-import/setup-machine'

const homes: string[] = []
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }) })

it('imports visible turns of catalogued live sessions and leaves deleted sessions and tool output behind', () => {
  const home = mkdtempSync(join(tmpdir(), 'workbuddy-history-'))
  homes.push(home)
  const root = join(home, '.workbuddy')
  const folder = join(root, 'projects', 'sample')
  mkdirSync(folder, { recursive: true })
  const db = new Database(join(root, 'workbuddy.db'))
  const live = '00000000-0000-4000-8000-000000000001'
  const deleted = '00000000-0000-4000-8000-000000000002'
  try {
    db.exec('CREATE TABLE sessions(id TEXT,user_id TEXT,custom_title TEXT,title TEXT,deleted_at INTEGER)')
    const add = db.prepare('INSERT INTO sessions VALUES(?, ?, null, ?, ?)')
    add.run(live, 'fixture', 'Desk', null)
    add.run(deleted, 'fixture', 'Discarded', 123)
    add.run('00000000-0000-4000-8000-000000000003', '', 'No account', null)
  } finally { db.close() }
  const message = (type: string, role: string, text: string) =>
    JSON.stringify({ sessionId: live, type, role, content: [{ type: 'text', text }], timestamp: 123 })
  writeFileSync(join(folder, live + '.jsonl'), [
    message('message', 'user', '<system-reminder>context</system-reminder><user_query>Question</user_query>'),
    message('function_call_result', 'assistant', 'Hidden'),
    message('message', 'assistant', 'Answer'),
  ].join('\n'))
  writeFileSync(join(folder, deleted + '.jsonl'), message('message', 'user', 'Deleted'))
  const unidentified = '00000000-0000-4000-8000-000000000003'
  writeFileSync(join(folder, unidentified + '.jsonl'), '')
  const machine = { ...thisMachine(), home }
  const { rows } = workBuddySessions(machine)
  expect(rows.filter(row => !row.error).map(row => row.sourceId)).toEqual([live])
  expect(rows.find(row => row.sourceId === unidentified)?.error).toBe('history-unidentified-account:')
  const liveRow = rows.find(row => row.sourceId === live)!
  const rescan = () => workBuddySessions(machine).rows.find(row => row.sourceId === live)!
  expect(workBuddyConversation(liveRow, machine)).toEqual({ sourceId: live, title: 'Desk', messages: [
    { role: 'user', text: 'Question', at: 123 }, { role: 'assistant', text: 'Answer', at: 123 },
  ] })
  const path = liveRow.path!
  const fragment = '{"sessionId":'
  appendFileSync(path, '\n' + fragment)
  expect(workBuddyConversation(rescan(), machine)).toMatchObject({
    messages: [{ text: 'Question' }, { text: 'Answer' }], warning: 'history-partial-line:',
  })
  expect(rescan().version).not.toBe(liveRow.version)
  const complete = message('message', 'user', 'The third turn')
  appendFileSync(path, complete.slice(fragment.length))
  expect(workBuddyConversation(rescan(), machine)?.messages.map(m => m.text)).toEqual(['Question', 'Answer', 'The third turn'])
  appendFileSync(path, '\n{"type":\n' + message('message', 'user', 'After corruption'))
  expect(() => workBuddyConversation(liveRow, machine)).toThrow('transcript-unreadable')
  truncateSync(path, 32 * 1024 * 1024 + 1)
  expect(rescan().error).toBe('history-too-large:')
})
