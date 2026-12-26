import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { runInAction } from 'mobx'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { registerSessionLocaleResources, translateSessionMessage } from '@renderer/localization/locale-store'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { followRendererSession, queryClient as replicaClient } from '@/lib/replica'
import { modalStore } from '@renderer/lib/modal/modal-store'
import type { AgentPayload } from '@shared/core/agents/agent-payload'
import '@/styles/tokens.css'
import '@renderer/index.css'

const active = vi.hoisted(() => ({ store: null as unknown, provider: '', source: null as unknown, agents: [] as AgentPayload[], expired: false, created: [] as unknown[] }))
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({
  useAgentAuthStatus: () => ({ auth: active.expired ? { status: { kind: 'unauthenticated', reason: 'expired' }, login: null } : null, refresh: async () => {} }),
  useExpiredAgentIds: () => new Set(),
}))
vi.mock('@renderer/features/tabs/pane-context', () => ({
  PaneContext: React.createContext(null),
  PaneProvider: ({ children }: { children: React.ReactNode }) => children,
  usePaneContext: () => ({ pane: { resolvedTabs: [{ isActive: true, kind: 'acp-chat', resource: { store: active.store } }] } }),
}))
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({ sessionRegistry: { get: () => active.source, allSessions: () => new Map() } }))
// session-selectors reads the registry through page-sessions-lookup: route it to the stand-in above, as its import did.
vi.mock('@renderer/features/sessions/stores/page-sessions-lookup', async () => {
  const { sessionRegistry } = await import('@renderer/features/sessions/stores/session-registry')
  return { bindPageSessionsLookup: () => {}, lookupPageSessions: (sessionId: string) => sessionRegistry.get(sessionId) }
})
vi.mock('@renderer/lib/chat/use-session-chat-layout', () => ({ useSessionChatLayout: () => ({ preset: 'single', userGutter: 0 }) }))
vi.mock('@renderer/features/integrations/use-connected-issue-providers', () => ({ useConnectedIssueProviders: () => ({ connectedProviders: [], isProviderUsable: () => false }) }))
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({ usePromptLibrary: () => ({ value: [] }) }))
vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({ state: 'value', value: active.agents, stale: false, error: null }), useAgent: () => ({ state: 'unknown' }), useAgentIcon: () => undefined,
}))

Object.defineProperty(window, 'electronAPI', {
  configurable: true,
  value: { invoke: async (channel: string) => channel === 'agents.modelCatalog' ? { state: { kind: 'unknown' }, refreshing: false } : [], eventOn: () => () => {}, eventSend: () => {}, getPathForFile: () => '',
    subscribeAppActive: (listener: (active: boolean) => void) => { listener(true); return () => {} },
  },
})
const { AcpChatStore } = await import('@renderer/features/sessions/acp/acp-chat-store')
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state')
const { AcpChatPanel } = await import('@renderer/features/sessions/acp/acp-chat-panel')
let root: Root | null = null
let host: HTMLDivElement | null = null
let store: InstanceType<typeof AcpChatStore> | null = null
let client: QueryClient | null = null

followRendererSession('SIGNED_IN', 'reader')
beforeEach(() => { replicaClient.clear() })

afterEach(() => {
  modalStore.closeModal()
  active.expired = false
  active.created = []
  root?.unmount()
  host?.remove()
  store?.dispose()
  client?.clear()
  root = null
  host = null
  store = null
  active.store = null
  active.provider = ''
  active.agents = []
  active.source = null
})


function harness(id: string, declared: boolean): AgentPayload {
  return { id, name: id, status: 'available', reading: 'installed', command: id, capabilities: {
    acp: { kind: 'supported' }, autoApprove: { kind: 'none' }, models: { kind: 'none' }, effort: { kind: 'none' },
    sessions: {}, sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
    auth: { kind: 'supported', ...(declared ? { connections: { kind: 'managed' } } : {}), methods: [{ kind: 'cli-login', id: `${id}-login`, name: id, args: ['login'] }] },
    // #2507:OpenCode 这类家登的是它 CLI 自己那一份,另能接一把 API Key。
    ...(id === 'opencode' ? { apiKeyConnection: { kind: 'supported', endpoint: 'none', model: 'none', evidence: 'test' } } : {}),
  } } as unknown as AgentPayload
}

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({
    refreshAuthStatus: async () => ({ success: true, data: { kind: 'unauthenticated' } }),
    listConnections: async () => ({ success: true, data: [active.expired ? { id: 'saved-expired', kind: 'account', name: 'Saved plan', current: true } : { id: 'native', kind: 'native', name: 'CLI', current: true }] }),
    readSubscription: async () => ({ success: true, data: { payer: 'not-signed-in' } }),
    // #4530: Codex signs an expired saved account in again through a staged attempt bound to that account's identity.
    createConnection: async (input: Record<string, unknown>) => {
      active.created.push(input)
      return { success: true, data: { id: 'codex-reauth-attempt', kind: 'account', name: 'Saved plan', current: false } }
    },
    cancelLogin: async () => ({ success: true }),
  }),
}))

// 「重新登录」/「去登录」打开的都是这一家的连接面板(#2507);一个连接都没有(没登上的「现有 CLI 配置」不列)
// 就直接是「添加连接」表单 —— ❌ 先弹一个只有占位的菜单(owner 2026-11-12)。关掉回到原会话、原草稿。
it.each([{ provider: 'claude', declared: false }, { provider: 'claude', declared: true }, { provider: 'codex', declared: false }, { provider: 'codex', declared: true }, { provider: 'opencode', declared: false }].map(item => ({ ...item, expired: false })).concat([{ provider: 'claude', declared: true, expired: true }, { provider: 'codex', declared: true, expired: true }]).map(item => ({ ...item, revoked: false, startup: false })).concat([
  { provider: 'codex', declared: true, expired: true, revoked: true, startup: false },
  { provider: 'codex', declared: true, expired: true, revoked: true, startup: true },
]))('the real $provider declared=$declared expired=$expired revoked=$revoked startup=$startup login action keeps the same unsent draft', async ({ provider, declared, expired, revoked, startup }) => {
  registerSessionLocaleResources()
  setLocalePreference('en-US')
  await page.viewport(1100, 740)
  const id = `connection-${provider}`
  active.provider = provider
  active.expired = expired
  active.agents = [harness(provider, declared)]
  active.source = { sessions: new Map([[id, { status: 'idle', markSeen: async () => {}, data: { id, providerId: provider, firstUtterance: 'Original task', platformModel: null } }]]) }
  store = new AcpChatStore(id, 'project')
  active.store = store
  const current = store
  const submit = vi.spyOn(current, 'submitPrompt').mockResolvedValue()
  current.chatState.transcript.history.seed([{
    id: 'old-turn', seq: 0, initiator: 'user',
    ...(expired && !startup ? { outcome: { kind: 'error' as const, signInRequired: true, ...(revoked ? { signInReason: 'revoked' as const } : {}) } } : {}),
    items: [{ kind: 'message', id: 'old-user', seq: 0, role: 'user', text: 'Original task' }],
  }])
  const internals = current as unknown as { _bootstrapped: boolean }
  runInAction(() => {
    internals._bootstrapped = true
    current.historyLoading = false
    current.messageCount = 1
    current.loadError = startup ? { kind: 'auth_required', message: 'Refresh token was revoked', signInReason: 'revoked' }
      : expired ? null : { kind: 'auth_required', message: 'Configure the provider connection' }
    current.setDraftText('Unsent session draft')
  })
  host = document.createElement('div')
  host.className = 'emlight gugu-skin'
  host.style.height = '700px'
  document.body.append(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const errors: unknown[] = []
  root = createRoot(host, { onUncaughtError: error => errors.push(error) })
  root.render(<LocalizationProvider><QueryClientProvider client={client}><MessageProvider locale="en-US" translate={translateSessionMessage}><AcpChatPanel /></MessageProvider></QueryClientProvider></LocalizationProvider>)
  const href = location.href
  const signIn = page.getByRole('button', { name: translateSessionMessage(expired ? 'chat.signInAgain' : 'transcript.condition.signIn'), exact: true })
  await until('session sign-in is visible or its real tree failed', () => errors.length > 0 || signIn.query() !== null)
  expect(errors).toEqual([])
  if (revoked) expect(host.textContent).toContain('sign-in was replaced by another client')
  await userEvent.click(signIn)
  if (expired) {
    await until('the saved account opens the existing login dialog directly', () => modalStore.activeModalId === 'agentSignInModal')
    if (provider === 'codex') {
      expect(active.created).toEqual([{ providerId: 'codex', kind: 'account', reauthenticateConnectionId: 'saved-expired' }])
      expect(modalStore.activeModalArgs).toMatchObject({ providerId: provider, connectionId: 'codex-reauth-attempt' })
    } else {
      expect(active.created).toEqual([])
      expect(modalStore.activeModalArgs).toMatchObject({ providerId: provider, connectionId: 'saved-expired' })
    }
    expect(document.querySelector('.subscription-connection-menu[data-open], .subscription-connection-form')).toBeNull()
  } else if (provider === 'opencode') {
    // OpenCode's only account is its CLI's own sign-in (owner 2026-11-30): the action opens that sign-in, no panel first.
    await until('the sign-in window opens directly', () => modalStore.activeModalId === 'agentSignInModal')
    expect(modalStore.activeModalArgs).toMatchObject({ providerId: 'opencode' })
    expect(document.querySelector('.subscription-connection-menu[data-open], .subscription-connection-form')).toBeNull()
  } else {
    await expect.element(page.getByRole('dialog', { name: `Add a ${provider} account`, exact: true })).toBeVisible()
    expect(document.querySelector('.subscription-connection-menu[data-open]')).toBeNull()
    expect(document.querySelector('.subscription-connection-form [role="tab"], .subscription-connection-form input[type="password"]')).toBeNull()
    await expect.element(page.getByRole('button', { name: 'Add and sign in', exact: true })).toBeVisible()
    await userEvent.click(page.getByRole('button', { name: 'Close', exact: true }))
    await until('the connection form has closed', () => document.querySelector('.subscription-connection-form') === null)
  }
  expect(current.sessionId).toBe(id)
  expect(active.store).toBe(current)
  expect(current.draftText).toBe('Unsent session draft')
  expect(host.textContent).toContain('Original task')
  expect(location.href).toBe(href)
  expect(submit).not.toHaveBeenCalled()
})

it('the condition row the panel writes into the long-lived store holds data only, no panel closures', async () => {
  registerSessionLocaleResources()
  setLocalePreference('en-US')
  const id = 'condition-data-only'
  active.provider = 'claude'
  active.agents = [harness('claude', false)]
  active.source = { sessions: new Map([[id, { status: 'idle', markSeen: async () => {}, data: { id, providerId: 'claude', firstUtterance: 'Original task', platformModel: null } }]]) }
  store = new AcpChatStore(id, 'project')
  active.store = store
  const current = store
  const internals = current as unknown as { _bootstrapped: boolean }
  runInAction(() => {
    internals._bootstrapped = true
    current.historyLoading = false
    current.loadError = { kind: 'auth_required', message: 'Configure the provider connection' }
  })
  host = document.createElement('div')
  document.body.append(host)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root = createRoot(host)
  root.render(<LocalizationProvider><QueryClientProvider client={client}><MessageProvider locale="en-US" translate={translateSessionMessage}><AcpChatPanel /></MessageProvider></QueryClientProvider></LocalizationProvider>)
  await until('the panel wrote its condition row', () => (current.chatState.session.state.condition?.actions?.length ?? 0) > 0)
  // The store outlives the panel; a closure kept here would retain the unmounted panel's whole DOM tree.
  const values = (current.chatState.session.state.condition?.actions ?? []).flatMap(action => Object.values(action))
  expect(values.filter(value => typeof value === 'function')).toEqual([])
})
