import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { ListRow } from '@/components/ui/ListRow'
import { Avatar } from '@/components/Avatar'
import { NotificationRow } from '@/components/needsYou/NotificationRow'
import type { NotificationEntry } from '@/lib/notification-center'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/mobile/phone-inbox.css'
import '@/mobile/partners/partners.css'

vi.mock('@/hooks/useAgentDisplayStatus', () => ({ useAgentDisplayStatuses: () => ({ codex: 'error' }) }))
vi.mock('@/lib/agentPresenceMobx', async () => {
  const { presentAgentStatus } = await import('@gugu/core/shared/agentStatusPresentation')
  return { observedAgentPresence: () => ({ presentation: presentAgentStatus({ reading: { status: 'needs_user', detail: 'approval' } }) }) }
})

const PHONE_INBOX_TITLE_GAP = 12

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => { harness.cleanup(); delete document.documentElement.dataset.theme })

const waiting: NotificationEntry = {
  key: 'agent:host/waiting', kind: 'agent', title: 'Codex 1', at: 0, read: false, tone: 'needs_user',
  agent: { userId: 'codex', deviceId: 'host', sessionId: 'waiting' },
}

it.each(['light', 'dark'].flatMap(theme => [360, 390].map(width => ({ theme, width }))))(
  '$theme $width: the bell and the message list it takes the place of share avatar slots, title starts and attention anchors', async ({ theme, width }) => {
    await page.viewport(width, 844)
    document.documentElement.dataset.theme = theme
    await renderWithAppProviders(harness,
      <div data-phone-shell="" style={{ width, padding: 8 }}><div data-phone-root-list="chats"><div role="listbox">
        <div data-notification-scroll="" style={{ padding: '0 8px' }}><NotificationRow entry={waiting} mobile onOpen={() => {}} /></div>
        <div data-notification-original-list="">
          <ListRow mobile data-chat-row="" title="group" leading={<Avatar name="group" variant="group" size={40} />} />
          <ListRow mobile data-chat-row="" title="ordinary agent" leading={<Avatar name="ordinary agent" seed="codex" size={40} isAgent agentStatus="error" />} />
        </div>
      </div></div></div>,
      { chat: { identitiesById: { codex: displayIdentity('codex', { type: 'agent', display_name: 'Codex 1' }) } } },
    )
    const rows = [...harness.container.querySelectorAll<HTMLElement>('.gg-list-row')]
    expect(rows).toHaveLength(3)
    const slots = rows.map(row => row.querySelector<HTMLElement>('.gg-list-row-leading')!.getBoundingClientRect())
    const titles = rows.map(row => row.querySelector<HTMLElement>('.gg-list-row-title')!.getBoundingClientRect())
    for (const row of rows) expect(row.getBoundingClientRect().width).toBeGreaterThan(300)
    for (const slot of slots) { expect(slot.width).toBe(40); expect(slot.height).toBe(40); expect(slot.x).toBe(slots[0].x) }
    for (const title of titles) expect(title.x).toBe(slots[0].right + PHONE_INBOX_TITLE_GAP)
    const art = rows.map(row => row.querySelector<HTMLElement>('canvas, img[data-face], [data-avatar-empty]')!.getBoundingClientRect())
    art.forEach((rect, i) => {
      expect(rect.width).toBe(40); expect(rect.height).toBe(40)
      expect(rect.x + rect.width / 2).toBe(slots[i].x + slots[i].width / 2)
      expect(rect.y + rect.height / 2).toBe(slots[i].y + slots[i].height / 2)
    })
    // Every status mark is the avatar's bottom-right corner (Avatar.tsx @@@avatar-status-corner), 2px outside its edges:
    // an unread bell line's status and an ordinary agent's status (owner 11-24).
    const pending = rows[0].querySelector<HTMLElement>('.av-status')!.getBoundingClientRect()
    const ordinary = rows[2].querySelector<HTMLElement>('.av-status')!.getBoundingClientRect()
    for (const [mark, index] of [[pending, 0], [ordinary, 2]] as const) {
      expect(mark.right).toBe(slots[index].right + 2)
      expect(mark.bottom).toBe(slots[index].bottom + 2)
    }
    // The status mark lives on the avatar, never at the row's end, and a bell line carries no count beside it.
    expect(rows[0].querySelector('.gg-list-row-trailing [role="img"]')).toBeNull()
    expect(rows[0].querySelector('[data-shape="count"]')).toBeNull()
  },
)

it('keeps desktop leading geometry at its existing content size', async () => {
  await harness.render(<ListRow title="Desktop" leading={<Avatar name="Desktop" seed="desktop" size="sm" isAgent />} />)
  const slot = harness.container.querySelector<HTMLElement>('.gg-list-row-leading')!.getBoundingClientRect()
  expect(slot.width).toBe(32); expect(slot.height).toBe(32)
})

it('reserves the same slot when artwork has a different intrinsic aspect ratio', async () => {
  await harness.render(<div data-phone-shell=""><div data-phone-root-list="chats">
    <ListRow mobile title="Wide artwork" leading={<svg width={120} height={24} viewBox="0 0 120 24" aria-hidden><rect width={120} height={24} /></svg>} />
    <ListRow mobile title="Small artwork" leading={<svg width={20} height={20} viewBox="0 0 20 20" aria-hidden><circle cx={10} cy={10} r={10} /></svg>} />
  </div></div>)
  const rows = [...harness.container.querySelectorAll<HTMLElement>('.gg-list-row')]
  for (const row of rows) {
    const slot = row.querySelector<HTMLElement>('.gg-list-row-leading')!.getBoundingClientRect()
    const art = row.querySelector('svg')!.getBoundingClientRect()
    expect(slot.width).toBe(48); expect(slot.height).toBe(48)
    expect(art.width).toBeGreaterThan(0); expect(art.width).toBeLessThanOrEqual(48)
    expect(art.x + art.width / 2).toBe(slot.x + slot.width / 2)
    expect(art.y + art.height / 2).toBe(slot.y + slot.height / 2)
    expect(row.querySelector('.gg-list-row-title')!.getBoundingClientRect().x).toBe(slot.right + PHONE_INBOX_TITLE_GAP)
  }
})
