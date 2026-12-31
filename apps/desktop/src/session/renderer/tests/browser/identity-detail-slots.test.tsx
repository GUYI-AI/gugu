import { expect, it, vi } from 'vitest'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { readShellSlots } from '@/lib/shellSlots'
import { CHAT_LIST_SLOT_KEY } from '@/lib/sidebarChatsBridge'
import { IdentityDetailSlot } from '@/components/IdentityDetailSlot'

// Count calls at the panel boundary without including any of the list's own asynchronous updates.
const renderPanel = vi.hoisted(() => vi.fn(() => null))
vi.mock('@/components/ChatListPanel', () => ({ ChatListPanel: renderPanel }))
vi.mock('@gugu/edition/renderer', async original => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>()
  const IdentityDetail = ({ id }: { id: string }) => <span>{id}</span>
  return { edition: { ...edition, directory: { ...edition.directory, IdentityDetail } } }
})

const { ChatListSlotHost } = await import('@/components/ChatListSlotHost')
await import('@renderer/lib/stores/app-state')

it('moves the identity window without publishing shell changes or rendering the chat list', async () => {
  const shell = createReactHarness(), rows = createReactHarness()
  const slots = readShellSlots()!
  const target = document.body.appendChild(document.createElement('aside'))
  slots.setSlot(CHAT_LIST_SLOT_KEY, target)
  try {
    await renderWithAppProviders(shell, <ChatListSlotHost />, { auth: null, contacts: {}, chat: { chats: [] } })
    expect(renderPanel).toHaveBeenCalled()
    renderPanel.mockClear()
    const snapshot = slots.getSlots()
    const draw = (offset: number) => rows.render(<>{[offset, offset + 1].map(id =>
      <div key={id}><IdentityDetailSlot id={String(id)} placement="tree" /><IdentityDetailSlot id={String(id)} placement="list" /></div>,
    )}</>)
    await draw(1)
    expect(rows.container.textContent).toBe('1122')
    await draw(2)
    expect(rows.container.textContent).toBe('2233')
    await rows.render(<></>)
    expect(slots.identityDetails?.getSlots().size).toBe(0)
    expect(slots.getSlots()).toBe(snapshot)
    expect(renderPanel).not.toHaveBeenCalled()
  } finally {
    rows.cleanup()
    shell.cleanup()
    slots.setSlot(CHAT_LIST_SLOT_KEY, null)
    target.remove()
  }
})
