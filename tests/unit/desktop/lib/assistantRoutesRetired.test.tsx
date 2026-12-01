// @vitest-environment jsdom
// The assistant is retired (gugu-dev#1708): every route into it falls back to its chat as an ordinary chat, whichever route
// it is (verify-pass1 D10: a notification row landed on the blank new-task page), through the real decision
// (lib/assistantEntry.ts) and the real inputs it reads; no route has an answer of its own.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openAssistantEntry } from '../../../../apps/desktop/src/lib/assistantEntry'
import { installAssistantShellBridge, publishAssistantShell, type AssistantShellSnapshot } from '../../../../apps/desktop/src/lib/assistantShellBridge'
import { UI_EVENTS } from '../../../../apps/desktop/src/lib/uiEvents'
import { NavigationStore } from '../../../../apps/desktop/src/session/renderer/lib/stores/navigation-store'
import { appState } from '../../../../apps/desktop/src/session/renderer/lib/stores/app-state'
import { sessionViewCanActivate } from '../../../../apps/desktop/src/session/renderer/features/sessions/session-view-guard'
import '../../../../apps/desktop/src/i18n/registerAssistantCatalog'

const OWNER = '11000000-0000-4000-8000-000000000001'
const DM = '33000000-0000-4000-8000-000000000003'
const ASSISTANT = 'assistant-agent'

const session = vi.hoisted(() => ({ agentId: 'assistant-agent' }))
vi.mock('@renderer/lib/modal/modal-store', () => ({ modalStore: { closeModal: vi.fn() } }))
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { history: { start: vi.fn(), push: vi.fn() }, sidebar: { revealActiveSession: vi.fn() }, navigation: { currentViewId: 'home', viewParamsStore: {}, navigate: vi.fn() } } }))
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }))
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => ({ agentUserId: session.agentId }) } }))
vi.mock('@renderer/features/projects/project-presence', () => ({ projectPresence: () => 'present' }))
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({ getSessionManagerStore: () => ({ listState: 'read', sessions: new Map([['task', { data: { archivedAt: null } }]]) }) }))
vi.mock('@renderer/features/sessions/leave-session-view', () => ({ sessionLeaveDestination: () => ({ viewId: 'new-session' }) }))

const shell = (over: Partial<AssistantShellSnapshot> = {}): AssistantShellSnapshot => ({
  cloudAvailable: false, canHostHere: true, cloud: null, loadError: null,
  assistant: { id: ASSISTANT, display_name: '咕咕', avatar: null, created_at: null },
  assistantState: 'found', ownerName: 'U', ownerId: OWNER, chatId: DM, home: null, setup: null, member: false, preparing: false, ...over,
})

/** What the window was asked to open, as a link: the chat shell's single door (lib/guguLinks.ts). */
const opened: unknown[] = []
const settings: unknown[] = []
const onLink = (event: Event) => { event.preventDefault(); opened.push((event as CustomEvent<{ target: unknown }>).detail.target) }
const onSettings = (event: Event) => settings.push((event as CustomEvent).detail)
beforeEach(() => {
  installAssistantShellBridge()
  publishAssistantShell(shell())
  session.agentId = ASSISTANT
  opened.length = 0; settings.length = 0
  window.addEventListener('gugu:open-link-target', onLink)
  window.addEventListener(UI_EVENTS.openSettings, onSettings)
})
afterEach(() => {
  window.removeEventListener('gugu:open-link-target', onLink)
  window.removeEventListener(UI_EVENTS.openSettings, onSettings)
  publishAssistantShell(shell({ assistant: null, assistantState: 'none', chatId: null, ownerId: null }))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('every route into the retired assistant', () => {
  it('an entry (the settings links ask the same) opens its chat as any chat', () => {
    openAssistantEntry()
    expect(opened).toEqual([{ kind: 'chat', chatId: DM }])
    expect(settings).toEqual([])
  })

  // With no assistant, the entry sends nobody to set one up — not the Apps page, not a chat, not Settings.
  it('with no assistant yet, the same entry goes nowhere: no Apps page, no chat, no Settings page', () => {
    publishAssistantShell(shell({ assistant: null, assistantState: 'none', chatId: null }))
    openAssistantEntry()
    expect(opened).toEqual([])
    expect(settings).toEqual([])
  })

  it('restoring the window to the assistant\'s own session view: its chat opens as any chat; the person is not left on a blank page', async () => {
    const store = new NavigationStore(appState.history)
    store.registerView('session')
    store.registerView('home')
    store.registerView('app')
    store.registerGuard('session', sessionViewCanActivate)
    store.restoreSnapshot({ currentViewId: 'session', viewParams: { session: { projectId: 'project', sessionId: 'task' } } })
    expect(store.currentViewId).toBe('home')
    // Opened once the navigation settled, not from inside the guard.
    expect(opened).toEqual([])
    await Promise.resolve()
    expect(opened).toEqual([{ kind: 'chat', chatId: DM }])
  })

  it('navigating to the assistant\'s own session (a notification, a link, an old layout) opens its chat as any chat, exactly once', async () => {
    const store = new NavigationStore(appState.history)
    store.registerView('session')
    store.registerView('home')
    store.registerGuard('session', sessionViewCanActivate)
    store.navigate('session', { projectId: 'project', sessionId: 'task' })
    expect(store.currentViewId).toBe('home')
    await Promise.resolve()
    expect(opened).toEqual([{ kind: 'chat', chatId: DM }])
    // Nothing is opened for a task that is not the assistant's.
    opened.length = 0
    session.agentId = 'ordinary-agent'
    store.navigate('session', { projectId: 'project', sessionId: 'task' })
    await Promise.resolve()
    expect(store.currentViewId).toBe('session')
    expect(opened).toEqual([])
  })

  it('opens nothing for the assistant\'s session while it is not known which chat is its chat: nothing is guessed', async () => {
    publishAssistantShell(shell({ assistantState: 'loading', chatId: null }))
    const store = new NavigationStore(appState.history)
    store.registerView('session')
    store.registerView('home')
    store.registerGuard('session', sessionViewCanActivate)
    // The decision waits (the assistant is still being read): no chat to open, and none is made up.
    store.navigate('session', { projectId: 'project', sessionId: 'task' })
    await Promise.resolve()
    expect(opened).toEqual([])
  })
})
