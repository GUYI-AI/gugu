// @vitest-environment jsdom
import { act, cloneElement, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Popover } from '@/components/ui/Popover'
import type { ActiveMemberProfile } from '@/components/memberProfileModels'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { PhoneRoomComposerControls } from '@/mobile/chat/PhoneRoomComposerControls'

const fixture = vi.hoisted(() => ({ openSession: vi.fn<(id: string, from: string) => boolean>() }))
vi.mock('@/mobile/chat/phone-sidebar-navigation', async original => ({
  ...await original<object>(),
  openPhoneSidebarSession: fixture.openSession,
}))
vi.mock('@/components/session-watch/useAgentSessionRow', () => ({
  useAgentSessionRow: () => ({ session: { projectId: 'project', conversationId: 'agent-task' } }),
}))
vi.mock('@/hooks/useAgentActivityMs', () => ({ useAgentActivityMs: () => () => 0 }))
vi.mock('@/store/chatContext', async original => ({
  ...await original<object>(),
  useChatStore: () => ({ chats: [], identitiesById: {} }),
}))
vi.mock('react-i18next', async original => ({
  ...await original<object>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))
// The menu is Base UI's; here only what the room does with it matters: a row's press closes it, as a menu row does.
vi.mock('@/mobile/chat/PhoneRoomMenu', () => ({
  PhoneRoomMenu: ({ open, onOpenChange, control, children }: { open: boolean; onOpenChange: (open: boolean) => void; control: ReactElement<{ onClick?: () => void }>; children: ReactNode }) => <>
    {cloneElement(control, { onClick: () => onOpenChange(!open) })}
    {open ? <section data-sheet onClick={() => onOpenChange(false)}>{children}</section> : null}
  </>,
  PhoneMenuList: ({ children }: { children: ReactNode }) => children,
  PhoneMenuState: ({ kind, title, onRetry }: { kind: string; title: string; onRetry?: () => void }) =>
    <div><span role={kind === 'failed' ? 'alert' : 'status'}>{title}</span>{onRetry && <button onClick={onRetry}>retry</button>}</div>,
  PhoneMenuRows: <T,>({ items, children }: { items: T[]; children: (item: T) => ReactNode }) => items.map(children),
  PhoneAgentMenuItem: ({ name, row, onClick }: { name: string; row: Record<string, string>; onClick: () => void }) => <button {...row} onClick={onClick}>{name}</button>,
}))
vi.mock('@/mobile/composer/PhoneComposerControls', () => ({
  PhoneComposerControl: ({ label, testId, onClick }: { label: string; testId: string; onClick?: () => void }) =>
    <button data-testid={testId} onClick={onClick}>{label}</button>,
  PhoneComposerControlRow: ({ children }: { children: ReactNode }) => children,
}))

const profile: MemberProfileCardModel = {
  id: 'agent', displayName: 'My Agent', avatar: null, email: null, type: 'agent', ownerUserId: 'owner', role: 'member',
  membership: 'current', profileScope: 'group', agentStatus: 'idle',
}
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.openSession.mockReset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it.each([true, false])('closes the roster and falls back to the room callback only when sidebar routing cannot open the task (%s)', async routed => {
  fixture.openSession.mockReturnValue(routed)
  const fallback = vi.fn()
  await act(async () => root.render(<PhoneRoomComposerControls chatId="room" topics={[]} topicsReady current={null}
    onPick={vi.fn()} members={[profile]} roster={{ ready: true, failed: false, retry: vi.fn() }} userId="owner"
    profileOpener={{ handle: Popover.createHandle<ActiveMemberProfile>() }} onOpenAgent={fallback} />))

  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="phone-room-agents"]')?.click())
  const agent = host.querySelector<HTMLButtonElement>('[data-testid="phone-room-agent"]')
  expect(agent?.dataset.entry).toBe('session')
  await act(async () => agent?.click())

  expect(fixture.openSession).toHaveBeenCalledExactlyOnceWith('agent-task', 'chat:room')
  expect(host.querySelector('[data-sheet]')).toBeNull()
  if (routed) expect(fallback).not.toHaveBeenCalled()
  else expect(fallback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'agent',
    session: { projectId: 'project', sessionId: 'agent-task' } }))
})

it('shows a cold topic failure and retries using the existing topic reader', async () => {
  const retryTopics = vi.fn()
  await act(async () => root.render(<PhoneRoomComposerControls chatId="room" topics={[]} topicsReady={false}
    topicRead={{ failed: true, retry: retryTopics }} current={null} onPick={vi.fn()}
    members={[]} roster={{ ready: true, failed: false, retry: vi.fn() }} userId="owner"
    profileOpener={{ handle: Popover.createHandle<ActiveMemberProfile>() }} />))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="phone-room-topics"]')?.click())
  const alert = host.querySelector('[data-sheet] [role=alert]')
  expect(alert?.textContent).toBe('topicsFailed')
  expect(host.querySelector('[data-sheet] [role=status]')).toBeNull()
  await act(async () => alert?.parentElement?.querySelector('button')?.click())
  expect(retryTopics).toHaveBeenCalledOnce()
})
