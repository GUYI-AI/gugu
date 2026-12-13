// @vitest-environment jsdom
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { DropdownMenu } from '../../../apps/desktop/src/components/ui/Menu'
import { SessionActions, SessionMenuButton, type SessionMenuTarget } from '../../../apps/desktop/src/components/session-watch/SessionsPage'
import { UI_EVENTS } from '../../../apps/desktop/src/lib/uiEvents'
import { createReactHarness } from '../../support/testHarness'

// The phone session page's ⋯ (gd#2363): for an agent of mine, 「智能体设置」 heads the menu, a separator below it, and it asks
// the shell for the same settings modal as desktop's details page (UI_EVENTS.openAgentSettings → AgentSettingsHost).
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  updateSession: vi.fn(),
  cancelPhoneSessionTurn: vi.fn(),
}))

const session = { conversationId: 's1', projectId: 'p1', title: 'Codex 3', harness: 'codex', runtime: 'acp', agentStatus: null, lastInteractedAt: '2026-12-06T10:00:00.000Z', supported: true } as SessionpageSessionSummary
const target: SessionMenuTarget = { deviceId: 'device-1', session, phoneHost: false }

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

function Page({ settingsAgentId }: { settingsAgentId: string | null }) {
  const [menu] = useState(() => DropdownMenu.createHandle<SessionMenuTarget>())
  return <>
    <SessionMenuButton menu={menu} target={target} size="md" testId="menu-button" />
    <SessionActions menu={menu} settingsAgentId={settingsAgentId} />
  </>
}

async function openMenu(settingsAgentId: string | null) {
  await harness.render(<Page settingsAgentId={settingsAgentId} />)
  await act(async () => harness.container.querySelector<HTMLButtonElement>('[data-testid="menu-button"]')!.click())
  const menu = document.querySelector('[role="menu"]')
  expect(menu).not.toBeNull()
  return menu!
}

it('heads the menu with 智能体设置 and a separator for my agent, and asks the shell to open its settings', async () => {
  const menu = await openMenu('agent-1')
  const first = menu.querySelector('[role="menuitem"]')
  expect(first?.getAttribute('data-testid')).toBe('agent-watch-session-agent-settings')
  expect(first?.nextElementSibling?.getAttribute('data-slot')).toBe('menu-separator')
  expect(menu.querySelector('[data-testid="agent-watch-session-pin"]')).not.toBeNull()
  const asked: unknown[] = []
  const listen = (event: Event) => asked.push((event as CustomEvent).detail)
  window.addEventListener(UI_EVENTS.openAgentSettings, listen)
  await act(async () => (first as HTMLElement).click())
  window.removeEventListener(UI_EVENTS.openAgentSettings, listen)
  expect(asked).toEqual([{ agentUserId: 'agent-1' }])
})

it('has no 智能体设置 when the agent is not mine', async () => {
  const menu = await openMenu(null)
  expect(menu.querySelector('[data-testid="agent-watch-session-agent-settings"]')).toBeNull()
  expect(menu.querySelector('[role="menuitem"]')?.getAttribute('data-testid')).toBe('agent-watch-session-pin')
})
