// @vitest-environment jsdom
// The assistant is retired (gugu-dev#1708): every entry to it asks the one decision, and that decision is its chat as any
// chat. Nothing sends a person to set one up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decideAssistantEntry, openAssistantEntry, openAssistantPageInApp, readAssistantEntryTarget } from '../../../../apps/desktop/src/lib/assistantEntry'
import { installAssistantShellBridge, publishAssistantShell, type AssistantShellSnapshot } from '../../../../apps/desktop/src/lib/assistantShellBridge'
import { appState } from '../../../../apps/desktop/src/session/renderer/lib/stores/app-state'

const host = vi.hoisted(() => ({ sessionHost: true }))
vi.mock('../../../../apps/desktop/src/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../apps/desktop/src/platform')>()
  return { ...actual, platform: new Proxy(actual.platform, { get: (target, key) => (key === 'capabilities' ? { ...target.capabilities, sessionHost: host.sessionHost } : Reflect.get(target, key)) }) }
})

const OWNER = '11000000-0000-4000-8000-000000000001'
const DM = '33000000-0000-4000-8000-000000000003'

const shell = (over: Partial<AssistantShellSnapshot> = {}): AssistantShellSnapshot => ({
  cloudAvailable: false, canHostHere: true, cloud: null, loadError: null,
  assistant: { id: 'assistant', display_name: '咕咕', avatar: null, created_at: null },
  assistantState: 'found', ownerName: 'U', ownerId: OWNER, chatId: DM, home: null, setup: null, member: false, preparing: false, ...over,
})
const none = () => shell({ assistant: null, assistantState: 'none', chatId: null })

describe('decideAssistantEntry', () => {
  it('opens an assistant someone has as its chat, any chat', () => {
    expect(decideAssistantEntry(shell())).toEqual({ kind: 'chat', chatId: DM })
  })

  it('has nowhere to go with no assistant, and waits while it is not known', () => {
    expect(decideAssistantEntry(none())).toEqual({ kind: 'setup' })
    expect(decideAssistantEntry(shell({ assistantState: 'loading', chatId: null }))).toEqual({ kind: 'wait' })
    expect(decideAssistantEntry(null)).toEqual({ kind: 'wait' })
    expect(decideAssistantEntry(shell({ ownerId: null }))).toEqual({ kind: 'wait' })
  })
})

describe('entries', () => {
  const opened: unknown[] = []
  const settings: unknown[] = []
  const onLink = (event: Event) => { event.preventDefault(); opened.push((event as CustomEvent<{ target: unknown }>).detail.target) }
  const onSettings = (event: Event) => settings.push((event as CustomEvent).detail)
  beforeEach(() => {
    installAssistantShellBridge()
    publishAssistantShell(shell())
    appState.navigation.navigate('home')
    opened.length = 0; settings.length = 0
    window.addEventListener('gugu:open-link-target', onLink)
    window.addEventListener('__open_settings', onSettings)
  })
  afterEach(() => {
    window.removeEventListener('gugu:open-link-target', onLink)
    window.removeEventListener('__open_settings', onSettings)
    expect(settings).toEqual([])
    publishAssistantShell(shell({ assistant: null, assistantState: 'none', chatId: null, ownerId: null }))
  })

  it('open the assistant\'s chat as any chat', () => {
    expect(readAssistantEntryTarget()).toEqual({ kind: 'chat', chatId: DM })
    openAssistantEntry()
    expect(opened).toEqual([{ kind: 'chat', chatId: DM }])
    opened.length = 0
    expect(openAssistantPageInApp('settings')).toBe(true)
    expect(opened).toEqual([{ kind: 'chat', chatId: DM }])
    expect(appState.navigation.currentViewId).toBe('home')
  })

  it('with no assistant send nobody to set one up; its connected apps are the person\'s installed connectors', () => {
    publishAssistantShell(none())
    openAssistantEntry()
    expect(openAssistantPageInApp('settings')).toBe(false)
    expect(opened).toEqual([])
    expect(appState.navigation.currentViewId).toBe('home')
    expect(openAssistantPageInApp('connected-apps')).toBe(true)
    expect(appState.navigation.currentViewId).toBe('apps')
    expect(appState.navigation.viewParamsStore.apps).toMatchObject({ location: { tab: 'connectors', installed: { direct: true } } })
    appState.navigation.navigate('home')
    host.sessionHost = false
    try { expect(openAssistantPageInApp('connected-apps')).toBe(false) } finally { host.sessionHost = true }
    expect(opened).toEqual([])
  })
})
