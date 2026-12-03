import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { followRendererSession, queryClient } from '@/lib/replica'
import { createRoot, type Root } from 'react-dom/client'
import { useState } from 'react'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { composerModelOptions } from '@renderer/features/sessions/session-config/platform-model-options'
import { modelProviderIcon } from '@renderer/features/sessions/session-config/model-provider-icon'
import { ThemeProvider } from '@gugu/session-ui/react/primitives'
import { i18n, setLocalePreference } from '@/i18n'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { AgentPayload } from '@shared/core/agents/agent-payload'
import type { HarnessConnection } from '@gugu/session-core/workspace-server/agent-config'
import { useConnectionPanel } from '@renderer/features/settings/subscriptions/use-connection-panel'
// A provider's subscription readings on this machine (the replicas' keys: [model, device, machine, provider, …]).
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { modalStore } from '@renderer/lib/modal/modal-store'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import { runInAction } from 'mobx'
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

const control = vi.hoisted(() => ({
  state: 'unauthenticated',
  /** 「现有 CLI 配置」那一份的登录读数(按连接问);缺席时与 `state` 一样。 */
  nativeState: null as string | null,
  payer: 'not-signed-in',
  hold: null as Promise<void> | null,
  connections: [] as HarnessConnection[],
  created: null as Record<string, unknown> | null,
  selected: '',
  rejectSelect: false,
  busy: false,
  removed: [] as Array<{ connectionId: string; stopBusySessions?: boolean }>,
  /** What the real sign-in window started its login with (#3857: it opens nested in the detail, not via the global store). */
  login: null as Record<string, unknown> | null
}))

const NAMES: Record<string, string> = { codex: 'Codex', claude: 'Claude', pi: 'Pi', opencode: 'OpenCode', amp: 'Amp', kilocode: 'Kilo Code' }

function agent(id: string): AgentPayload {
  const login = id === 'pi' || id === 'amp'
    ? { kind: 'none' }
    : id === 'kilocode'
      ? { kind: 'supported', methods: [], vendorKey: { envVars: ['KILO_API_KEY'], unsetEnv: ['KILO_API_KEY'] } }
      : { kind: 'supported', methods: [{ kind: 'cli-login', id: `${id}-login`, name: id, args: ['login'] }] }
  return {
    id,
    name: NAMES[id] ?? id,
    status: 'available',
    reading: 'installed',
    command: id,
    installOptions: [],
    capabilities: {
      hostDependency: { updates: { kind: 'none' }, uninstall: { kind: 'none' } },
      hooks: { kind: 'none' },
      sessions: { kind: 'stateless' },
      auth: login
    }
  } as unknown as AgentPayload
}

// Only the host boundary answers fixtures. The detail, menu, nested form and all
// Base UI portals are real components, with the product styles and localization.
vi.mock('@renderer/lib/ipc', async (original) => {
  const actual = await original<typeof import('@renderer/lib/ipc')>()
  const pending = () => new Promise(() => {})
  const agents = {
    getManagement: async (id: string) => agent(id),
    list: async () => [agent('claude'), agent('codex')],
    listIcons: async () => ({}),
    listAgentInstallationStatus: async () => [],
    getSettings: async () => null,
    modelCatalog: async () => ({ state: { kind: 'ready', models: [] }, refreshing: false })
  }
  return {
    ...actual,
    rpcOn: () => ({ agents }),
    onMachineEvent: () => () => {},
    events: { on: () => () => {} },
    rpc: new Proxy(
      {},
      { get: (_, key) => (key === 'agents' ? agents : new Proxy({}, { get: () => pending })) }
    )
  }
})

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({
    refreshAuthStatus: async ({ connectionId }: { connectionId?: string }) => {
      if (!connectionId && control.hold) await control.hold
      return {
        success: true,
        data: { kind: connectionId === 'native' ? (control.nativeState ?? control.state) : control.state }
      }
    },
    listCustomModels: async () => ({ success: true, data: [] }),
    listConnections: async () => ({ success: true, data: [...control.connections] }),
    readSubscription: async () => {
      if (control.hold) await control.hold
      return { success: true, data: { payer: control.payer } }
    },
    readSubscriptionUsage: async () => ({
      success: true,
      data: { kind: 'unavailable', reason: 'not-signed-in' }
    }),
    createConnection: async (input: Record<string, unknown>) => {
      control.created = input
      const created: HarnessConnection = {
        id: 'api',
        kind: 'account',
        name: 'Saved API',
        current: false
      }
      control.connections.push(created)
      return { success: true, data: created }
    },
    // 宿主那一层的规矩(host.connections.db.test.ts 实跑):删当前连接 = 切回原生,有会话在忙先拒,带「关掉」才删。
    removeConnection: async (input: { providerId: string; connectionId: string; stopBusySessions?: boolean }) => {
      control.removed.push({ connectionId: input.connectionId, ...(input.stopBusySessions ? { stopBusySessions: true } : {}) })
      const target = control.connections.find((c) => c.id === input.connectionId)
      if (target?.current && control.busy && !input.stopBusySessions) {
        return {
          success: false,
          error: { type: 'invalid-state', message: 'busy', sessionsBusy: { providerId: input.providerId, count: 1 } }
        }
      }
      control.connections = control.connections
        .filter((c) => c.id !== input.connectionId)
        .map((c) => (target?.current ? { ...c, current: c.id === 'native' } : c))
      return { success: true }
    },
    selectConnection: async ({ providerId, connectionId, stopBusySessions }: { providerId: string; connectionId: string; stopBusySessions?: boolean }) => {
      // 「关掉并切换」= 正在工作的也关掉:宿主不再以「在忙」拒。
      if (control.rejectSelect && !(control.busy && stopBusySessions)) {
        control.selected = 'rejected'
        return {
          success: false,
          error: {
            type: 'invalid-state',
            message: 'Connection could not switch',
            ...(control.busy ? { sessionsBusy: { providerId, count: 2 } } : {})
          }
        }
      }
      control.selected = connectionId
      control.state = 'authenticated'
      control.connections = control.connections.map((c) => ({
        ...c,
        current: c.id === connectionId
      }))
      return { success: true }
    }
  })
}))

// 登录态那份 live store 走另一条宿主通道;这里只要它不答(状态那一行由套餐读数说)。
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({
  useAgentAuthStatus: () => ({ auth: null, refresh: async () => {} }),
  useAgentAuthStatuses: (_: string, programs: unknown[]) => ({ auths: programs.map(() => null), refresh: async () => {} }),
  useExpiredAgentIds: () => new Set()
}))

vi.mock('@renderer/lib/acp/auth-login-binding', () => ({
  AcpAuthLoginBinding: {
    create: async (args: Record<string, unknown>) => {
      control.login = args
      return {
      sendInput: () => {},
      resize: () => {},
      markUrlHandled: () => {},
      dispose: () => {},
      status: {
        follow: (listener: (state: unknown) => void) => {
          listener({ status: { kind: 'unauthenticated' }, login: null })
          return () => {}
        }
      }
    }
    }
  }
}))

/** The sign-in a detail asked for opens nested in that detail (@@@modal-surface): the real window, and its login. */
const nestedSignIn = async (login: Record<string, unknown>) => {
  await until('the sign-in opens nested in the detail', () => document.querySelector('[data-surface-modal="agentSignInModal"][data-nested]') !== null)
  expect(modalStore.isOpen, 'not through the global modal store').toBe(false)
  await until('the real sign-in starts its login', () => control.login !== null)
  expect(control.login).toMatchObject(login)
}

// The panels open inside the signed-in app: the model catalog a switch refreshes is an account's reading.
followRendererSession('SIGNED_IN', 'reader')

let root: Root
let host: HTMLDivElement
let client: QueryClient
beforeEach(() => {
  setLocalePreference('en-US')
  control.state = 'unauthenticated'
  control.nativeState = null
  control.payer = 'not-signed-in'
  control.hold = null
  control.created = null
  control.selected = ''
  control.rejectSelect = false
  control.busy = false
  control.removed = []
  control.login = null
  control.connections = [{ id: 'native', kind: 'native', name: 'CLI', current: true }]
  // The subscription readings are replicas: they live in the one client (lib/replica), cleared after each case.
  client = queryClient
  host = document.createElement('div')
  host.className = 'gugu-skin emlight'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  modalStore.closeModal()
  root.unmount()
  client.clear()
  host.remove()
})

function render(node: React.ReactNode) {
  root.render(
    <QueryClientProvider client={client}>
      <SessionLocalizationProvider>{node}</SessionLocalizationProvider>
    </QueryClientProvider>
  )
}

const box = (element: Element) => {
  const { x, y, width, height } = element.getBoundingClientRect()
  return { x, y, width, height }
}

function SessionDraft({ id = 'codex', machine = null }: { id?: string; machine?: string | null }) {
  const [prompt, setPrompt] = useState('Original draft')
  const panel = useConnectionPanel()
  return (
    <>
      <input aria-label="Task draft" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      <button type="button" onClick={event => panel.show(agent(id), machine, event.currentTarget)}>
        Manage connection
      </button>
      {panel.panel}
    </>
  )
}

it.each(['light', 'dark'] as const)('%s: lists configured models without a vendor sign-in row', async theme => {
  await page.viewport(1024, 640)
  setLocalePreference('zh-CN')
  await i18n.changeLanguage('zh-CN')
  const html = document.documentElement
  const previousTheme = html.getAttribute('data-theme')
  html.dataset.theme = theme
  host.className = `gugu-skin em${theme}`
  host.style.cssText = 'position:fixed;inset:0;display:flex;align-items:end;justify-content:center;padding:48px;background:var(--bg)'
  const select = vi.fn()
  try {
    const models = composerModelOptions(null, [
      { id: 'claude-sonnet-4.6', displayName: 'Claude Sonnet 4.6', creditMultiplier: 1.5, contextWindow: 200_000 },
      { id: 'claude-opus-4.6', displayName: 'Claude Opus 4.6', creditMultiplier: 3, contextWindow: 200_000 },
    ], { icon: modelProviderIcon })
    render(<ThemeProvider theme={theme}><ChatComposer
      modelOptions={models}
      selectedModel="platform:claude-sonnet-4.6"
      onModelChange={select}
      onManageModels={vi.fn()}
      onSubmit={vi.fn()}
    /></ThemeProvider>)
    await userEvent.click(page.getByTestId('composer-model-trigger'))
    const choice = page.getByRole('option', { name: /Claude Opus 4.6/ })
    await expect.element(choice).toBeVisible()
    const popup = choice.element().closest<HTMLElement>('[data-slot="combobox-content"]')!
    expect(popup.querySelector('[data-testid="composer-model-unlock"]')).toBeNull()
    expect(popup.textContent).not.toMatch(/你的 Claude Code 模型|登录 Claude Code|sign in/i)
    if (import.meta.env.VITE_MODEL_MENU_CAPTURE === '1') {
      await untilStable('the model menu has settled', () => box(popup))
      await page.screenshot({ element: popup, path: `model-menu-no-sign-in-${theme}.png` })
    }
    await userEvent.click(choice)
    expect(select).toHaveBeenCalledWith('platform:claude-opus-4.6')
  } finally {
    if (previousTheme === null) html.removeAttribute('data-theme')
    else html.setAttribute('data-theme', previousTheme)
    setLocalePreference('en-US')
    await i18n.changeLanguage('en-US')
  }
})

// 面板(新建任务、会话里打开的那份)同一条:第一把 key 被「在忙」拒了,菜单打开,里面同一句、同一个「关掉并切换」。
it('a task panel shows the busy refusal of its first vendor key with Close and switch', async () => {
  control.rejectSelect = true
  control.busy = true
  render(<SessionDraft id="kilocode" />)
  await userEvent.click(page.getByRole('button', { name: 'Manage connection', exact: true }))
  await expect.element(page.getByRole('dialog', { name: 'Add a Kilo Code account', exact: true })).toBeVisible()
  expect(document.querySelector('.subscription-connection-form input[type="url"], .subscription-connection-form input[name="models"]')).toBeNull()
  await userEvent.fill(page.getByLabelText('API Key', { exact: true }), 'fixture-key')
  await userEvent.click(page.getByRole('button', { name: 'Save connection', exact: true }))
  await until('the menu carries the refusal and its way out', () =>
    !!document.querySelector('.subscription-connection-menu [data-testid="subscription-close-and-switch"]'))
  expect(document.querySelector('.subscription-connection-menu [role="status"]')?.textContent).toContain('2 Kilo Code sessions')
  expect(control.connections.find((c) => c.current)?.id).toBe('native')
  await userEvent.click(page.getByTestId('subscription-close-and-switch'))
  await until('the key becomes current', () => control.selected === 'api')
})

it('a rejected task connection remains visible with its cause and keeps the original draft and connection', async () => {
  control.state = 'authenticated'
  control.nativeState = 'authenticated'
  control.rejectSelect = true
  control.connections.push({ id: 'api', kind: 'account', name: 'Saved API', current: false })
  render(<SessionDraft />)
  await userEvent.click(page.getByRole('button', { name: 'Manage connection', exact: true }))
  await userEvent.click(page.getByTestId('connection-use-api'))
  await until('the host refused the switch', () => control.selected === 'rejected')
  await until(
    'the refusal is shown',
    () =>
      document
        .querySelector('.subscription-connection-menu [role="alert"]')
        ?.textContent?.includes('Connection could not switch') === true
  )
  // The refusal stays where it was asked: the menu is still open, not exit-animating with the notice inside it.
  expect(document.querySelector('.subscription-connection-menu')?.hasAttribute('data-open')).toBe(
    true
  )
  expect(control.connections.find((c) => c.current)?.id).toBe('native')
  expect((host.querySelector('input') as HTMLInputElement).value).toBe('Original draft')
})

it('working sessions refuse a task connection switch with a calm status and keep the native connection', async () => {
  control.state = 'authenticated'
  control.nativeState = 'authenticated'
  control.rejectSelect = true
  control.busy = true
  control.connections.push({ id: 'api', kind: 'account', name: 'Saved API', current: false })
  render(<SessionDraft />)
  await userEvent.click(page.getByRole('button', { name: 'Manage connection', exact: true }))
  await userEvent.click(page.getByTestId('connection-use-api'))
  await until(
    'the busy refusal is rendered',
    () =>
      document
        .querySelector('.subscription-connection-menu [role="status"]')
        ?.textContent?.includes('2 Codex sessions') === true
  )
  expect(document.querySelector('.subscription-connection-menu')?.hasAttribute('data-open')).toBe(
    true
  )
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(document.querySelector('[role="status"]')?.classList.contains('subscription-error')).toBe(
    false
  )
  expect(control.connections.find((c) => c.current)?.id).toBe('native')
})

it('a task on another machine signs in that machine\'s own CLI from Add connection', async () => {
  runInAction(() =>
    remoteHostsStore.hosts.set('dev-walk', {
      device: { id: 'dev-walk', label: '走查机', isOnline: true, platform: 'linux', lastSeenAt: null, sessionDigest: null, directTerminal: false },
      link: 'open',
      synced: true,
    } as never)
  )
  try {
    render(<SessionDraft id="opencode" machine="dev-walk" />)
    await userEvent.click(page.getByRole('button', { name: 'Manage connection', exact: true }))
    await expect.element(page.getByRole('dialog', { name: 'Add a OpenCode account', exact: true })).toBeVisible()
    await userEvent.click(page.getByRole('button', { name: 'Sign in', exact: true }))
    expect(modalStore.activeModalId).toBe('agentSignInModal')
    expect(modalStore.activeModalArgs).toMatchObject({
      providerId: 'opencode',
      remote: { deviceId: 'dev-walk', deviceLabel: '走查机', command: 'opencode login' }
    })
    expect(control.created).toBeNull()
  } finally {
    runInAction(() => remoteHostsStore.hosts.delete('dev-walk'))
  }
})
