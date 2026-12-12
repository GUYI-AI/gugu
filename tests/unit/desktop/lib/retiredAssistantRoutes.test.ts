// @vitest-environment jsdom
// The assistant is retired (gugu-dev#1708): every old route to it opens its chat as any chat. Nothing sends a person to
// set one up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { retiredAssistantIdOf } from '@gugu/core/shared/retiredAssistant'
import { openRetiredAssistantChat, openRetiredAssistantPage, retiredAssistantChatId } from '../../../../apps/desktop/src/lib/retiredAssistantRoutes'
import { installShellIdentityBridge, publishShellIdentity, type ShellIdentity } from '../../../../apps/desktop/src/lib/shellIdentity'
import { appState } from '../../../../apps/desktop/src/session/renderer/lib/stores/app-state'

const host = vi.hoisted(() => ({ sessionHost: true }))
vi.mock('../../../../apps/desktop/src/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../apps/desktop/src/platform')>()
  return { ...actual, platform: new Proxy(actual.platform, { get: (target, key) => (key === 'capabilities' ? { ...target.capabilities, sessionHost: host.sessionHost } : Reflect.get(target, key)) }) }
})

const OWNER = '11000000-0000-4000-8000-000000000001'
const DM = '33000000-0000-4000-8000-000000000003'

const shell = (over: Partial<ShellIdentity> = {}): ShellIdentity => ({
  ownerId: OWNER, ownerName: 'U', ownerAvatar: null,
  retiredAssistant: { id: 'assistant', display_name: '咕咕', avatar: null }, retiredAssistantState: 'found', retiredAssistantChatId: DM, ...over,
})
const none = () => shell({ retiredAssistant: null, retiredAssistantState: 'none', retiredAssistantChatId: null })

describe('who it was', () => {
  it('is known once the shell recognised it; none is null; anything else is not known yet', () => {
    expect(retiredAssistantIdOf(shell())).toBe('assistant')
    expect(retiredAssistantIdOf(none())).toBeNull()
    expect(retiredAssistantIdOf(shell({ retiredAssistantState: 'loading', retiredAssistant: null }))).toBeUndefined()
    expect(retiredAssistantIdOf(null)).toBeUndefined()
  })
})

describe('old routes', () => {
  const opened: unknown[] = []
  const settings: unknown[] = []
  const onLink = (event: Event) => { event.preventDefault(); opened.push((event as CustomEvent<{ target: unknown }>).detail.target) }
  const onSettings = (event: Event) => settings.push((event as CustomEvent).detail)
  beforeEach(() => {
    installShellIdentityBridge()
    publishShellIdentity(shell())
    appState.navigation.navigate('home')
    opened.length = 0; settings.length = 0
    window.addEventListener('gugu:open-link-target', onLink)
    window.addEventListener('__open_settings', onSettings)
  })
  afterEach(() => {
    window.removeEventListener('gugu:open-link-target', onLink)
    window.removeEventListener('__open_settings', onSettings)
    expect(settings).toEqual([])
    publishShellIdentity(shell({ retiredAssistant: null, retiredAssistantState: 'none', retiredAssistantChatId: null, ownerId: null }))
  })

  it('open its chat as any chat', () => {
    expect(retiredAssistantChatId()).toBe(DM)
    expect(openRetiredAssistantChat()).toBe(true)
    expect(opened).toEqual([{ kind: 'chat', chatId: DM }])
    opened.length = 0
    expect(openRetiredAssistantPage('settings')).toBe(true)
    expect(opened).toEqual([{ kind: 'chat', chatId: DM }])
    expect(appState.navigation.currentViewId).toBe('home')
  })

  it('wait while it is not known which chat is its chat: nothing is guessed', () => {
    publishShellIdentity(shell({ retiredAssistantState: 'loading', retiredAssistantChatId: null }))
    expect(openRetiredAssistantChat()).toBe(false)
    expect(openRetiredAssistantPage('connected-apps')).toBe(false)
    expect(opened).toEqual([])
    expect(appState.navigation.currentViewId).toBe('home')
  })

  it('with none, send nobody to set one up; its connected apps are the person\'s installed connectors', () => {
    publishShellIdentity(none())
    expect(openRetiredAssistantChat()).toBe(false)
    expect(openRetiredAssistantPage('settings')).toBe(false)
    expect(opened).toEqual([])
    expect(appState.navigation.currentViewId).toBe('home')
    expect(openRetiredAssistantPage('connected-apps')).toBe(true)
    expect(appState.navigation.currentViewId).toBe('apps')
    expect(appState.navigation.viewParamsStore.apps).toMatchObject({ location: { tab: 'connectors', installed: { direct: true } } })
    appState.navigation.navigate('home')
    host.sessionHost = false
    try { expect(openRetiredAssistantPage('connected-apps')).toBe(false) } finally { host.sessionHost = true }
    expect(opened).toEqual([])
  })
})
