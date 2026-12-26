// @vitest-environment jsdom
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { DropdownMenu } from '../../../apps/desktop/src/components/ui/Menu'
import { SessionActions, SessionMenuButton, type SessionMenuTarget } from '../../../apps/desktop/src/components/session-watch/SessionsPage'
import { UI_EVENTS } from '../../../apps/desktop/src/lib/uiEvents'
import { updateSession } from '../../../apps/desktop/src/components/session-watch/sessionpage-rpc'
import { createReactHarness } from '../../support/testHarness'

// The phone session page's ⋯ (gd#2363): for an agent of mine, 「详情」 heads the menu, a separator below it, and it asks
// the shell for the same details as desktop (UI_EVENTS.openAgentDetails → AgentDetailsHost).
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  updateSession: vi.fn(),
  cancelPhoneSessionTurn: vi.fn(),
}))

const session = { conversationId: 's1', projectId: 'p1', title: 'Codex 3', harness: 'codex', runtime: 'acp', agentStatus: null, lastInteractedAt: '2026-12-06T10:00:00.000Z', supported: true } as SessionpageSessionSummary
const target: SessionMenuTarget = { deviceId: 'device-1', session, phoneHost: false }

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

function Page({ detailsAgentId }: { detailsAgentId: string | null }) {
  const [menu] = useState(() => DropdownMenu.createHandle<SessionMenuTarget>())
  return <>
    <SessionMenuButton menu={menu} target={target} size="md" testId="menu-button" />
    <SessionActions menu={menu} detailsAgentId={detailsAgentId} />
  </>
}

async function openMenu(detailsAgentId: string | null) {
  await harness.render(<Page detailsAgentId={detailsAgentId} />)
  await act(async () => harness.container.querySelector<HTMLButtonElement>('[data-testid="menu-button"]')!.click())
  const menu = document.querySelector('[role="menu"]')
  expect(menu).not.toBeNull()
  return menu!
}

it('heads the menu with 详情 and a separator for my agent, and asks the shell to open its details', async () => {
  const menu = await openMenu('agent-1')
  const first = menu.querySelector('[role="menuitem"]')
  expect(first?.getAttribute('data-testid')).toBe('agent-watch-session-agent-details')
  expect(first?.nextElementSibling?.getAttribute('data-slot')).toBe('menu-separator')
  expect(menu.querySelector('[data-testid="agent-watch-session-pin"]')).not.toBeNull()
  const asked: unknown[] = []
  const listen = (event: Event) => asked.push((event as CustomEvent).detail)
  window.addEventListener(UI_EVENTS.openAgentDetails, listen)
  await act(async () => (first as HTMLElement).click())
  window.removeEventListener(UI_EVENTS.openAgentDetails, listen)
  expect(asked).toEqual([{ agentUserId: 'agent-1' }])
})

it('has no 详情 when the agent is not mine', async () => {
  const menu = await openMenu(null)
  expect(menu.querySelector('[data-testid="agent-watch-session-agent-details"]')).toBeNull()
  expect(menu.querySelector('[role="menuitem"]')?.getAttribute('data-testid')).toBe('agent-watch-session-pin')
})

async function openRename() {
  await harness.render(<Page detailsAgentId={null} />)
  await act(async () => document.querySelector<HTMLElement>('[data-testid="menu-button"]')!.click())
  await act(async () => document.querySelector<HTMLElement>('[data-testid="agent-watch-session-rename"]')!.click())
}
const field = () => document.querySelector<HTMLInputElement>('[data-testid="agent-watch-session-rename-input"]')
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
  field()!.dispatchEvent(new Event('input', { bubbles: true }))
})
const save = () => act(async () => document.querySelector<HTMLElement>('[data-testid="agent-watch-session-rename-save"]')!.click())

it('renames a session in the shared name dialog and closes it', async () => {
  vi.mocked(updateSession).mockResolvedValue({} as never)
  await openRename()
  expect(field()!.value).toBe('Codex 3')
  await type('  Winter theme ')
  await save()
  expect(updateSession).toHaveBeenCalledExactlyOnceWith('device-1', { conversationId: 's1', title: 'Winter theme' })
  expect(field()).toBeNull()
})

it('stays open while it saves', async () => {
  let done = () => {}
  vi.mocked(updateSession).mockReset().mockReturnValue(new Promise((resolve) => { done = () => resolve({} as never) }))
  await openRename()
  await type('Winter theme')
  await save()
  const escape = () => act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  await escape()
  expect(field()).not.toBeNull()
  await act(async () => done())
  expect(field()).toBeNull()
})

it('gives up on a save that never answers after 15 seconds: says so, keeps the name and lets the person leave', async () => {
  vi.mocked(updateSession).mockReset().mockReturnValue(new Promise(() => {}))
  await openRename()
  await type('Winter theme')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await save()
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000) })
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
  } finally { vi.useRealTimers() }
  expect(document.querySelector('[role="alert"]')).not.toBeNull()
  expect(field()!.value).toBe('Winter theme')
  expect(field()!.disabled).toBe(false)
  await act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(field()).toBeNull()
})

it('after a save that timed out, sends the old name again instead of closing as unchanged', async () => {
  vi.mocked(updateSession).mockReset().mockReturnValueOnce(new Promise(() => {})).mockResolvedValue({} as never)
  await openRename()
  await type('Winter theme')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await save()
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
  } finally { vi.useRealTimers() }
  await type('Codex 3')
  await save()
  expect(updateSession).toHaveBeenLastCalledWith('device-1', { conversationId: 's1', title: 'Codex 3' })
  expect(field()).toBeNull()
})

it('keeps the dialog and the typed name when the computer refuses, and says why', async () => {
  vi.mocked(updateSession).mockReset().mockRejectedValue(new Error('This name is taken'))
  await openRename()
  await type('Winter theme')
  await save()
  expect(field()!.value).toBe('Winter theme')
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('This name is taken')
})
