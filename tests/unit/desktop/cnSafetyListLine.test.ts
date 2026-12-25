// @vitest-environment node
// China edition: the chat list never shows a blocked sender's words.
import { expect, it, vi } from 'vitest'
import type { ChatItem } from '@gugu/core/shared/types/chat'

const hidden = vi.hoisted(() => new Set<string>())
vi.mock('@gugu/core/shared/region', async original => ({ ...await original<object>(), CN_BUILD: true }))
vi.mock('../../../apps/desktop/src/lib/hiddenSenders', () => ({ hiddenSenders: () => hidden, provideHiddenSenders: () => undefined }))

const { createCellTable } = await import('../../../apps/desktop/src/lib/sync/cells')
const { createListView } = await import('../../../apps/desktop/src/lib/sync/listView')
const { readMyList } = await import('../../../apps/desktop/src/lib/sync/listAnswers')
const { i18n } = await import('../../../apps/desktop/src/i18n')
const { createServer, ME } = await import('./lib/sync/server')

it('says the message is hidden instead, and says it again when the block changes', async () => {
  const server = createServer(), table = createCellTable(ME), published: ChatItem[][] = []
  server.add('g', 'group')
  server.message('g', 'ann', false)
  const view = createListView({ table, quote: async previews => previews.map(() => null), publish: next => published.push(next), store: () => undefined, keeps: () => false })
  table.write([{ kind: 'read', asked: null, rows: readMyList(server.myList(null)).rows, sent: table.send() }])
  await Promise.resolve()
  const row = () => view.rows().find(one => one.id === 'g')!
  const words = row().last_message_preview
  expect(words).toMatch(/^m\d/)
  hidden.add('ann')
  view.mark(['g'])
  await Promise.resolve()
  expect(row().last_message_preview).toBe(i18n.t('safety.hidden', { ns: 'messaging' }))
  expect(row().last_message_preview).not.toBe(words)
})
