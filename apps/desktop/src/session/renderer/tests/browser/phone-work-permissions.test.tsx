import { useState } from 'react'
import { Sheet } from '@/components/ui/Sheet'
import { afterEach, expect, it, vi } from 'vitest'
import { bindDocumentKeys } from '@renderer/lib/commands/keyboard-dispatcher'
import { page, userEvent } from 'vitest/browser'
import { observer } from 'mobx-react-lite'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { AgentWatchScreen } from '@/components/session-watch/AgentWatchChrome'
import { PhoneSessionSidebarControls } from '@/mobile/chat/PhoneSessionSidebarControls'
import { usePhoneSessionSidebar } from '@/mobile/chat/usePhoneSessionSidebar'
import { followRendererSession } from '@/lib/replica'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import '@/i18n/registerMainCatalog'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { publishDirectoryDevices, updateDeviceSessions, removeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import { chat, device, createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/components/session-watch/agent-watch.css'
import '@/components/session-watch/phone-conversation.css'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const host = vi.hoisted(() => ({ set: vi.fn(), supported: true, selected: ':danger-full-access', fail: false, review: false }))
vi.mock('@/components/session-watch/sessionTimelineClient', async original => ({
  ...await original<typeof import('@/components/session-watch/sessionTimelineClient')>(),
  conversationOptionClient: () => {
    const read = () => ({
      mode: host.selected === 'plan' ? { selected: 'plan', available: [{ id: 'default', name: 'Ask' }] } : host.supported ? { selected: host.selected, available: [{ id: ':workspace', name: '编辑', description: '工作区权限' }, { id: ':danger-full-access', name: '完全访问', description: '保留原生权限含义' }, ...(host.review ? [{ id: 'auto-review', name: '自动模式', description: '原生审查' }] : [])] } : null,
      modeMap: host.selected === 'plan' ? { plan: { id: 'plan' }, 'read-only': { id: 'default' } } : { edit: { id: ':workspace' }, 'full-access': { id: ':danger-full-access' }, 'ai-review': { id: 'auto-review' } },
      model: { selected: 'native-model', available: [{ id: 'native-model', name: host.selected === 'plan' ? 'Claude' : 'Native Codex model' }] },
      effort: { selected: 'xhigh', available: [{ id: 'xhigh', name: 'Xhigh' }, { id: 'adaptive', name: 'Adaptive profile' }] },
      fast: null,
      modelMenu: { agentName: host.selected === 'plan' ? 'Claude' : 'Codex', conversationSelection: null, platformModels: [], ownCatalog: null, ownAuth: null },
    })
    return { read: async () => read(), set: async (dimension: string, value: string) => {
      host.set(dimension, value)
      if (host.fail) throw new Error('Permission update rejected')
      if (dimension === 'mode') host.selected = value
      return read()
    } }
  },
}))
let harness: ReturnType<typeof createReactHarness> | undefined
let dispose: (() => void) | undefined
let bodyClass = ''
let bodyStyle: string | null = null
const Conversation = observer(({ withWork = true, standalone }: { withWork?: boolean; standalone: boolean }) => {
  const sidebar = usePhoneSessionSidebar({ sessionId: 'room-task', entry: standalone ? null : 'chat:room' })
  const [shown, setShown] = useState(false)
  const [settingsHost, setHost] = useState<HTMLDivElement | null>(null)
  return <AgentWatchScreen detailsAgentId={standalone ? 'room-agent' : null} onOpenDetails={() => setShown(true)} title="权限验收任务" testId="permission-phone-work" bodyFill><SessionConversation
    timeline={emptyAgentWatchTimeline()} deviceId="qa-permission-device" sessionId="room-task" agentName={host.selected === 'plan' ? 'Claude' : 'Codex'} harness={host.selected === 'plan' ? 'claude' : 'codex'} nativeRecord sessionRuntime="acp"
    respondingItemId={null} onRespond={vi.fn()} onSend={vi.fn()} agentWorking={false}
    onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} permissionsInWork={standalone ? 'details' : true}
    composerControls={withWork ? (modelControl, model) => <PhoneSessionSidebarControls settingsHost={standalone ? settingsHost : undefined} sidebar={sidebar} modelControl={modelControl} model={model} /> : undefined}
  />
  {shown && <Sheet fullScreenMobile focusFrame onClose={() => setShown(false)} ariaLabel="详情"><div ref={setHost} /></Sheet>}
  </AgentWatchScreen>
})
async function mount({ withWork = true, width = 390, standalone = false }: { withWork?: boolean; width?: number; standalone?: boolean } = {}) {
  followRendererSession('SIGNED_IN', 'owner')
  await page.viewport(width, 844)
  document.documentElement.dataset.theme = 'dark'
  document.documentElement.setAttribute('data-phone-shell', '')
  bodyClass = document.body.className
  bodyStyle = document.body.getAttribute('style')
  document.body.classList.add('bg-background', 'gugu-skin', 'emdark')
  document.body.style.background = 'var(--background)'
  setLocalePreference('zh-CN')
  const chats = [chat({ id: 'room', kind: 'group', name: '权限验收群' })]
  publishChatSummaries(chats)
  dispose = installOwnedAgentEntry({ open: () => false, owns: () => true })
  publishDirectoryDevices([device('qa-permission-device', [], { is_online: true })])
  updateDeviceSessions('qa-permission-device', { projects: [{ id: 'workspace', name: 'Tasks', path: '', kind: 'workspace' }], sessions: [
    { conversationId: 'room-task', title: '权限验收任务', agent: { userId: 'room-agent' }, bornInChatId: standalone ? undefined : 'room', projectId: 'workspace', harness: host.selected === 'plan' ? 'claude' : 'codex', runtime: 'acp', agentStatus: 'idle' } as SessionpageSessionSummary,
  ], cached: false, loading: false, error: null })
  harness = createReactHarness()
  Object.assign(harness.container.style, { position: 'fixed', inset: '0', display: 'flex', flexDirection: 'column', padding: '16px' })
  await renderWithAppProviders(harness, <LocalizationProvider><SessionUiTheme theme="dark"><Conversation standalone={standalone} withWork={withWork} /></SessionUiTheme></LocalizationProvider>,
    { auth: { id: 'owner' }, chat: { chats }, contacts: { contacts: [] } })
  if (standalone) return
  await until('native mode options read', () => host.supported
    ? !!document.querySelector('[data-slot="composer-permission-mode"]') || !!document.querySelector('[data-testid="agent-watch-create-model-device"]')
    : !!document.querySelector('[data-testid="agent-watch-create-model-device"]'))
}
afterEach(() => {
  harness?.cleanup(); dispose?.(); removeDeviceSessions('qa-permission-device'); publishDirectoryDevices([])
  document.documentElement.removeAttribute('data-phone-shell')
  document.body.className = bodyClass
  if (bodyStyle === null) document.body.removeAttribute('style')
  else document.body.setAttribute('style', bodyStyle)
  host.set.mockClear(); host.supported = true; host.selected = ':danger-full-access'; host.fail = false; host.review = false
})


// Work owns permissions in this session, including while the expression picker is open.
const bottomPermission = () => document.querySelector<HTMLButtonElement>('[data-slot="composer-actions-start"] > .gg-composer-permission-trigger')
const bottomPermissionShown = () => bottomPermission()?.checkVisibility() === true
const workShown = () => document.querySelector('[data-testid="agent-watch-create-model-device"]')?.checkVisibility() === true

async function openPermissions(standalone = false) {
  await page.getByTestId(standalone ? 'agent-watch-title-details' : 'agent-watch-create-model-device').click()
  await expect.element(page.getByRole('button', { name: /思考强度.*超高/ })).toBeVisible()
  if (standalone) expect(document.querySelector('[data-dimension="machine"]')).not.toBeNull()
  const drill = page.getByRole('button', { name: /权限.*完全访问/ })
  await expect.element(drill).toHaveTextContent('完全访问')
  expect(bottomPermissionShown()).toBe(false)
  await drill.click()
}

it('shows the active Plan mode in Work without making it a permission tier', async () => {
  host.selected = 'plan'
  await mount({ width: 375 })
  await page.getByTestId('agent-watch-create-model-device').click()
  await expect.element(page.getByRole('button', { name: /思考强度.*超高/ })).toBeVisible()
  const drill = document.querySelector<HTMLButtonElement>('[data-dimension="permission"][data-testid="agent-watch-create-options-drill"]')!
  expect(drill.textContent).toContain('计划')
  await page.getByRole('button', { name: /权限.*计划/ }).click()
  await expect.element(page.getByRole('radio', { name: /每次询问/ })).toBeVisible()
  expect(page.getByRole('radio', { name: /计划/ }).elements()).toHaveLength(0)
  expect(host.set).not.toHaveBeenCalled()
})

it.each([false, true])('can lower full access from the title details or fallback Work menu (standalone: %s)', async standalone => {
  await mount({ standalone })
  if (standalone) {
    expect(document.querySelector('[data-testid="phone-room-topics"]')).toBeNull()
    expect(workShown()).toBe(false)
  }
  await openPermissions(standalone)
  const selected = page.getByRole('radio', { name: /完全访问/ })
  await expect.element(selected).toHaveAttribute('aria-checked', 'true')
  if (!standalone) await page.screenshot({ path: '__screenshots__/phone-work-permission-options.png' })
  await page.getByRole('radio', { name: /自动接受编辑/ }).click()
  await until('accepted native mode is shown in Work', () => document.querySelector('[data-dimension="permission"][data-testid="agent-watch-create-options-drill"]')?.textContent?.includes('自动接受编辑') === true)
  expect(host.set).toHaveBeenCalledTimes(1)
  expect(host.set).toHaveBeenCalledWith('mode', ':workspace')
  expect(bottomPermissionShown()).toBe(false)
  if (!standalone) await page.screenshot({ path: '__screenshots__/phone-work-permission-selected.png' })
  await page.getByRole('button', { name: /思考强度.*超高/ }).click()
  await expect.element(page.getByRole('radio', { name: /超高/ })).toHaveAttribute('aria-checked', 'true')
  await expect.element(page.getByRole('radio', { name: 'Adaptive profile' })).toBeVisible()
})

it('keeps a rejected change on the original mode and retains the existing error notice', async () => {
  host.fail = true
  await mount()
  await openPermissions()
  await page.getByRole('radio', { name: /自动接受编辑/ }).click()
  await until('host rejection is visible', () => document.body.textContent?.includes('Permission update rejected') === true)
  expect(host.selected).toBe(':danger-full-access')
  expect(host.set).toHaveBeenCalledTimes(1)
  expect(host.set).toHaveBeenCalledWith('mode', ':workspace')
  expect(document.querySelector('[data-dimension="permission"][data-testid="agent-watch-create-options-drill"]')?.textContent).toContain('完全访问')
})

it('retains the phone composer permission selector when there is no Work owner', async () => {
  await mount({ withWork: false })
  await until('fallback permission selector visible', () => !!document.querySelector('[data-slot="composer-permission-mode"]'))
  expect(document.querySelector('[data-slot="composer-permission-mode"]')?.textContent).toContain('完全访问')
  expect(host.set).not.toHaveBeenCalled()
})

it('retains the desktop composer permission selector even when Work ownership is requested', async () => {
  await mount({ width: 1100 })
  await until('desktop permission selector visible', () => !!document.querySelector('[data-slot="composer-permission-mode"]'))
  expect(document.querySelector('[data-slot="composer-permission-mode"]')?.textContent).toContain('完全访问')
  expect(host.set).not.toHaveBeenCalled()
})

it('does not invent permission choices when the host supplies no switchable mode group', async () => {
  host.supported = false
  await mount()
  await page.getByTestId('agent-watch-create-model-device').click()
  expect(document.querySelector('[data-dimension="permission"]')).toBeNull()
  expect(document.querySelector('[data-slot="composer-permission-mode"]')).toBeNull()
  expect(host.set).not.toHaveBeenCalled()
})

it('carries an admitted native Auto option through Work and reflects only the accepted host mode', async () => {
  host.review = true
  await mount()
  await openPermissions()
  await page.getByRole('radio', { name: /替我批准/ }).click()
  await until('accepted Auto mode is shown in Work', () => document.querySelector('[data-dimension="permission"][data-testid="agent-watch-create-options-drill"]')?.textContent?.includes('替我批准') === true)
  expect(host.set).toHaveBeenCalledExactlyOnceWith('mode', 'auto-review')
  expect(host.selected).toBe('auto-review')
  expect(bottomPermissionShown()).toBe(false)
})

it('does not offer Auto in Work when the host excludes it', async () => {
  await mount()
  await openPermissions()
  await expect.element(page.getByRole('radio', { name: /替我批准/ })).not.toBeInTheDocument()
  expect(host.set).not.toHaveBeenCalled()
})

it('retains the original mode when the host rejects Auto in Work', async () => {
  host.review = true
  host.fail = true
  await mount()
  await openPermissions()
  await page.getByRole('radio', { name: /替我批准/ }).click()
  await until('Auto rejection is visible', () => document.body.textContent?.includes('Permission update rejected') === true)
  expect(host.set).toHaveBeenCalledExactlyOnceWith('mode', 'auto-review')
  expect(host.selected).toBe(':danger-full-access')
  expect(document.querySelector('[data-dimension="permission"][data-testid="agent-watch-create-options-drill"]')?.textContent).toContain('完全访问')
})

it('keeps one permission control in Work while editing, blurring and clearing the draft', async () => {
  await mount()
  const editor = document.querySelector<HTMLElement>('[data-slot="composer-input"] [contenteditable]')!
  expect(workShown()).toBe(true)
  expect(bottomPermissionShown()).toBe(false)
  await userEvent.click(editor)
  await userEvent.keyboard('Ready to send?')
  await until('Send is offered for the draft', () => !!document.querySelector('[data-phone-draft-send]'))
  expect(editor.textContent).toContain('Ready to send?')
  expect(workShown()).toBe(true)
  expect(bottomPermissionShown()).toBe(false)
  const work = page.getByTestId('agent-watch-create-model-device').element()
  expect(work.getBoundingClientRect().top).toBeGreaterThanOrEqual(editor.getBoundingClientRect().bottom)

  await openPermissions()
  await page.getByRole('radio', { name: /自动接受编辑/ }).click()
  await until('the accepted mode shows in Work', () =>
    document.querySelector('[data-dimension="permission"][data-testid="agent-watch-create-options-drill"]')?.textContent?.includes('自动接受编辑') === true)
  expect(host.set).toHaveBeenCalledExactlyOnceWith('mode', ':workspace')
  await page.getByTestId('agent-watch-create-controls-sheet-close').click()
  editor.blur()
  await until('blur settles', () => !editor.contains(document.activeElement))
  expect(editor.textContent).toContain('Ready to send?')
  expect(workShown()).toBe(true)
  expect(bottomPermissionShown()).toBe(false)

  await userEvent.click(editor)
  await userEvent.keyboard(navigator.platform.includes('Mac') ? '{Meta>}a{/Meta}{Backspace}' : '{Control>}a{/Control}{Backspace}')
  await until('the draft is empty', () => !editor.textContent?.trim())
  editor.blur()
  expect(workShown()).toBe(true)
  expect(bottomPermissionShown()).toBe(false)

  await page.getByTestId('chat-composer-expressions').click()
  await expect.element(page.getByTestId('chat-composer-expression-panel')).toBeVisible()
  expect(workShown()).toBe(true)
  expect(bottomPermissionShown()).toBe(false)
  const unbind = bindDocumentKeys(document)
  try {
    await userEvent.keyboard('{Escape}')
    await expect.element(page.getByTestId('chat-composer-expression-panel')).not.toBeInTheDocument()
  } finally {
    unbind()
  }
  expect(workShown()).toBe(true)
  expect(bottomPermissionShown()).toBe(false)
})
