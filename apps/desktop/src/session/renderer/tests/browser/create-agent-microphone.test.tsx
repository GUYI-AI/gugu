import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { expectDesktopMicrophoneLower } from './composer-icon-ink'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from '@/lib/replica'
import { InitialSessionField } from '@renderer/features/sessions/session-config/initial-session-field'
import type { InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { i18n } from '@/i18n'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@renderer/lib/layout/navigation-provider', async original => ({ ...(await original<object>()), useNavigate: () => ({ navigate: vi.fn() }) }))
vi.mock('@renderer/lib/stores/use-agents', async original => ({ ...(await original<object>()), useAgents: () => ({ state: 'value', value: [] }) }))
vi.mock('@renderer/features/sessions/session-config/use-harness-model-options', () => ({
  useHarnessModelOptions: () => ({ options: {}, refresh: vi.fn(), state: { kind: 'ready', commands: [] } }),
}))

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); document.documentElement.removeAttribute('data-theme') })

it('the real desktop Create Agent field gives its microphone the attachment button size and color', async () => {
  await page.viewport(1000, 700)
  await i18n.changeLanguage('zh-CN')
  document.documentElement.dataset.theme = 'light'
  harness = createReactHarness()
  harness.container.style.cssText = 'width:900px;padding:16px'
  const state = creationState()
  await renderWithAppProviders(harness, <QueryClientProvider client={queryClient}><SessionUiTheme theme="light"><SessionLocalizationProvider>
    <InitialSessionField state={state} onSubmit={vi.fn()} />
  </SessionLocalizationProvider></SessionUiTheme></QueryClientProvider>, { contacts: {} })
  await until('actual creation microphone mounted', () => !!harness.container.querySelector('[data-voice-microphone]'))
  const mic = harness.container.querySelector<HTMLElement>('[data-voice-microphone]')!
  const attachment = harness.container.querySelector<HTMLElement>('[data-slot="composer-actions-start"] button')!
  expect(attachment).not.toBeNull()
  expect(attachment.getAttribute('aria-label')).toBe('添加附件')
  const micIcon = mic.querySelector('svg')!, attachmentIcon = attachment.querySelector('svg')!
  expect(attachmentIcon.getBoundingClientRect().width).toBe(16)
  expect.soft(micIcon.getBoundingClientRect().width).toBe(attachmentIcon.getBoundingClientRect().width)
  expect.soft(micIcon.getBoundingClientRect().height).toBe(attachmentIcon.getBoundingClientRect().height)
  expect.soft(getComputedStyle(mic).color).toBe(getComputedStyle(attachment).color)
  const toolbar = harness.container.querySelector<HTMLElement>('[data-slot="composer-toolbar"]')!
  expect(toolbar.querySelector('[data-testid="chat-composer-expressions"]')).toBeNull()
  await expectDesktopMicrophoneLower(toolbar, 'desktop-create-agent', { plus: attachment, emoji: null, mic })
  for (const side of ['start', 'end']) expect.soft(getComputedStyle(toolbar.querySelector(`[data-slot="composer-actions-${side}"]`)!).columnGap).toBe('2px')
  const send = toolbar.querySelector('button[aria-label="发送消息"]')!
  expect.soft(send.getBoundingClientRect().left - mic.getBoundingClientRect().right).toBe(2)
  if (import.meta.env.VITE_MICROPHONE_CAPTURE) await page.screenshot({
    element: harness.container.querySelector<HTMLElement>('[data-slot="composer"]')!,
    path: `__screenshots__/microphone/${import.meta.env.VITE_MICROPHONE_CAPTURE}/desktop-create-agent.png`,
  })
})

function creationState() {
  // Only the creation data is a fixture. InitialSessionField, its composer, both buttons and their styles are real.
  return {
    providerKnown: true, modelKnown: true, provider: null, providerError: null, setProvider: vi.fn(),
    prompt: '', setPrompt: vi.fn(), setMentionContext: vi.fn(),
    permissionMode: 'full-access', setPermissionMode: vi.fn(), autoApprove: true,
    model: null, setModel: vi.fn(), platformModels: [], platformModel: null, setPlatformModel: vi.fn(),
    platformNotice: null, harnessNotice: null, engineOutdated: false,
    connectionPanel: null, effortOptions: null, effortOptionsForModel: () => null, effort: null,
    setEffort: vi.fn(), defaultEffort: null, sessionView: 'general', sessionViewOffered: false,
    sessionViewLock: null, machine: null, attachments: [], attachmentEditSeq: 0, setAttachments: vi.fn(),
    retryAttachment: vi.fn(), enqueueAttachments: vi.fn(),
  } as unknown as InitialSessionState
}

it('keeps the optional terminal switch outside the compact draft and allows switching both ways', async () => {
  harness = createReactHarness()
  harness.container.style.cssText = 'width:400px;padding:16px'
  const setSessionView = vi.fn()
  const draw = (offered: boolean, view: 'general' | 'code') => renderWithAppProviders(harness,
    <QueryClientProvider client={queryClient}><SessionUiTheme theme="light"><SessionLocalizationProvider>
      <div className="agent-creation-editor">
        <InitialSessionField selectorHost={{ primary: null, access: null }} onSubmit={vi.fn()}
          state={{ ...creationState(), provider: 'codex', sessionViewOffered: offered, sessionView: view, setSessionView }} />
      </div>
    </SessionLocalizationProvider></SessionUiTheme></QueryClientProvider>, { contacts: {} })
  await draw(false, 'general')
  const control = page.getByTestId('session-view-control')
  expect(control.elements()).toHaveLength(0)
  for (const [current, next] of [['general', 'code'], ['code', 'general']] as const) {
    await draw(true, current)
    await userEvent.hover(control)
    const bar = harness.container.querySelector<HTMLElement>('[data-slot="composer-bar"]')!
    expect(control.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(bar.getBoundingClientRect().top)
    await page.getByTestId('session-view-' + next).click()
    expect(setSessionView).toHaveBeenLastCalledWith(next)
  }
  await draw(false, 'general')
  expect(control.elements()).toHaveLength(0)
})
