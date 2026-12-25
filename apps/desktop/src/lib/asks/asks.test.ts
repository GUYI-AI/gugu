// @vitest-environment jsdom
/** From "the person opened a delivery" to the card: the settings row and the screen are the only things stood in for. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MessageItem } from '@gugu/core/shared/types/chat'

const io = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  account: 'owner' as string | null,
  platform: 'electron',
  support: null as { chatId: string } | null,
  supportOffered: true,
  notify: vi.fn(),
  cards: [] as Array<{ deferred: boolean }>,
  troubleAt: 0,
  entries: [] as Array<{ at: number; tone?: string; tier?: string }>,
}))
vi.mock('../ownSettings', () => ({
  ownSettings: { fetch: async () => io.row, reread: async () => io.row },
  updateOwnSettingsKey: async (_user: string, _scope: string, key: string, edit: (value: unknown) => unknown) => {
    io.row = { ...io.row, [key]: edit(io.row[key]) }
    return { config: io.row }
  },
}))
vi.mock('../replica', () => ({ replicaAccount: () => ({ id: io.account }) }))
vi.mock('@gugu/core/cloud/optionalServices', () => ({ capabilityOffered: async (name: string) => name === 'support' && io.supportOffered }))
// Without the service its schema is not there either: reading it fails.
vi.mock('@/features/support/supportApi', () => ({ support: { fetch: async () => {
  if (!io.supportOffered) throw new Error('The schema must be one of the following: public')
  return io.support
} } }))
vi.mock('../../platform', () => ({ platform: { get kind() { return io.platform } } }))
vi.mock('../account/identityDirectoryBridge', () => ({
  readIdentityDirectoryBridge: () => ({ getSnapshot: () => ({ bot: { type: 'agent' }, friend: { type: 'human' } }) }),
}))
vi.mock('../notices', () => ({
  notify: io.notify, dismissNotice: vi.fn(), lastTroubleNoticeAt: () => io.troubleAt, persistentNotices: { read: () => io.cards },
}))
vi.mock('../notification-center', () => ({ readEntries: () => io.entries }))
vi.mock('@renderer/lib/open-web-link', () => ({ openExternalLinkInBrowser: vi.fn() }))

const { noteDeliveryOpened } = await import('.')

const from = (sender: string, chatId = 'chat') => ({ id: 'm', chat_id: chatId, sender_user_id: sender }) as MessageItem
const DAY = 24 * 60 * 60 * 1000
const start = new Date(2027, 0, 1, 12).getTime()

/** Open a delivery on the given day (0 = the first), then wait out the pause. */
async function openOn(day: number, message = from('bot'), link?: string) {
  vi.setSystemTime(start + day * DAY)
  noteDeliveryOpened(message, link)
  await vi.dynamicImportSettled()
  await vi.advanceTimersByTimeAsync(25_000)
}
const days = () => (io.row.asks as { deliveryDays: string[] } | undefined)?.deliveryDays ?? []

beforeEach(() => {
  Object.assign(io, { row: {}, account: 'owner', platform: 'electron', support: null, supportOffered: true, cards: [], troubleAt: 0, entries: [] })
  io.notify.mockClear()
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  document.body.innerHTML = ''
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('asks once, on the third day of deliveries at least a week after the first', async () => {
  await openOn(0)
  await openOn(1)
  await openOn(2)
  expect(io.notify).not.toHaveBeenCalled()
  await openOn(7)
  expect(io.notify).toHaveBeenCalledOnce()
  expect(io.notify.mock.calls[0]![0]).toMatchObject({ key: 'gugu.githubStar:owner', ongoing: true })
  expect(io.row.githubStarPrompt).toEqual({ shownAt: expect.any(Number) })
  await openOn(30)
  expect(io.notify).toHaveBeenCalledOnce()
})

it('counts and asks on an installation without the support service', async () => {
  io.supportOffered = false
  for (const day of [0, 1, 2, 9]) await openOn(day)
  expect(days()).toHaveLength(3)
  expect(io.notify).toHaveBeenCalledOnce()
})

it('counts only what an agent delivered, on the desktop, outside the support chat', async () => {
  await openOn(0, from('friend'))
  await openOn(0, from('bot'), 'https://example.com/page')
  io.platform = 'capacitor'
  await openOn(0)
  io.platform = 'electron'
  io.support = { chatId: 'help' }
  await openOn(0, from('bot', 'help'))
  expect(days()).toEqual([])
  await openOn(0, from('bot'), 'gugu-file://0b0e7c1e-3f4a-4a8e-9a57-6d0a1f2b3c4d')
  expect(days()).toEqual(['2027-01-01'])
})

it('does not ask an account the earlier card was shown to', async () => {
  io.row = { githubStarPrompt: { shownAt: 1 } }
  for (const day of [0, 1, 2, 9]) await openOn(day)
  expect(io.notify).not.toHaveBeenCalled()
})

it.each([
  ['a failure said on screen', () => { io.troubleAt = start + 9 * DAY - 60_000 }],
  ['a failed agent in the bell', () => { io.entries = [{ at: start + 9 * DAY - 60_000, tone: 'error' }] }],
  ['another card waiting', () => { io.cards = [{ deferred: false }] }],
  ['a dialog up', () => { document.body.innerHTML = '<div role="dialog">open</div>' }],
  ['a draft in the composer', () => { document.body.innerHTML = '<textarea data-testid="chat-composer">half a sentence</textarea>' }],
  ['a draft in an agent chat', () => { document.body.innerHTML = '<div data-testid="prompt-editor" contenteditable="true">half a sentence</div>' }],
  ['the window in the background', () => { vi.spyOn(document, 'hasFocus').mockReturnValue(false) }],
])('lets the moment pass with %s, and asks at a later quiet one', async (_name, trouble) => {
  for (const day of [0, 1, 2]) await openOn(day)
  trouble()
  await openOn(9)
  expect(io.notify).not.toHaveBeenCalled()
  expect(io.row.githubStarPrompt).toBeUndefined()
  Object.assign(io, { troubleAt: 0, entries: [], cards: [] })
  document.body.innerHTML = ''
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  await openOn(11)
  expect(io.notify).toHaveBeenCalledOnce()
})
