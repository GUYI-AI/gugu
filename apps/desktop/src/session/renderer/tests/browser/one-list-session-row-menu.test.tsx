/**
 * #2548 a standalone task without a 咕咕 identity is a row of the one list (OneListTaskRow). Right click = its session
 * menu (session-menu.ts entry 'one-list-task'): rename, archive, copy id and open in a window, archive through the one archive flow, on
 * the row's own task (not the one the main area shows).
 */
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'

const requestArchiveSession = vi.hoisted(() => vi.fn())
const withMountedSession = vi.hoisted(() => vi.fn((_projectId: string, _sessionId: string, run: () => void) => run()))

vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: {
    navigation: { currentViewId: 'session', viewParamsStore: { session: { projectId: 'workspace', sessionId: 'task-other' } } },
  },
  sidebarStore: {
    placement: {
      nodeById: new Map([['task-1', { item: { title: 'hey friend!', isPinned: false, time: Date.parse('2026-09-07T07:03:22Z'), presentation: null } }]]),
    },
  },
}))
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state')
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} }
})
vi.mock('@renderer/features/sessions/archive-session-flow', () => ({ requestArchiveSession, archiveSessionNow: () => {}, confirmArchive: () => {} }))
vi.mock('@renderer/features/sidebar/with-mounted-session', () => ({ withMountedSession }))
vi.mock('@renderer/features/sidebar/sidebar-session-item', () => ({ openSidebarSession: () => undefined }))
vi.mock('@/components/session-watch/StatusGlyph', () => ({ SessionAvatar: () => <span /> }))

import { TaskAgentRow } from '@/components/chat/chatList/TaskAgentRow'
import { OneListSessionMenu, OneListSessionRow } from '@renderer/features/sidebar/one-list-session-row'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@/styles/tokens.css'
import '@renderer/index.css'

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  host.className = 'gugu-skin emlight'
  host.style.width = '300px'
  document.body.append(host)
  root = createRoot(host)
  requestArchiveSession.mockClear()
  withMountedSession.mockClear()
})

afterEach(() => {
  root.unmount()
  host.remove()
})

const row = <OneListSessionRow projectId="workspace" sessionId="task-1" />
/** The same task once it has an identity and no conversation yet: the chat list draws it (SidebarTask). */
const identityRow = <TaskAgentRow agent={{ sessionId: 'task-1', agentUserId: null, title: 'Task one', time: 0, lit: false, open: () => {},
  menu: (at, onClose) => <OneListSessionMenu projectId="workspace" sessionId="task-1" at={at} onClose={onClose} /> }} />

async function openMenu(drawn = row): Promise<HTMLElement[]> {
  root.render(<SessionLocalizationProvider>{drawn}</SessionLocalizationProvider>)
  const at = '[data-task-row="task-1"], [data-task-agent-row="task-1"]'
  await until('task row mounted', () => host.querySelector(at) !== null)
  host.querySelector<HTMLElement>(at)!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }))
  await until('context menu items render', () => document.querySelectorAll('[role="menuitem"]').length > 0)
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
}

it.each([['no identity', row], ['identity, no conversation yet', identityRow]])('right click offers the session menu this row can act on: rename, archive, copy id, open in a window: %s', async (_where, drawn) => {
  const items = await openMenu(drawn)
  expect(items.map((item) => item.dataset.testid)).toEqual([
    'one-list-task-menu-rename',
    'one-list-task-menu-archive',
    'one-list-task-menu-copy-id',
    'one-list-task-menu-open-window',
  ])
})

it.each([['no identity', row], ['identity, no conversation yet', identityRow]])('archive runs the one archive flow on this row\'s task, mounting it first: %s', async (_where, drawn) => {
  const items = await openMenu(drawn)
  await userEvent.click(items.find((item) => item.dataset.testid === 'one-list-task-menu-archive')!)
  expect(withMountedSession).toHaveBeenCalledWith('workspace', 'task-1', expect.any(Function))
  expect(requestArchiveSession).toHaveBeenCalledWith({ sessionId: 'task-1' })
  await until('menu closed', () => document.querySelectorAll('[role="menuitem"]').length === 0)
})
