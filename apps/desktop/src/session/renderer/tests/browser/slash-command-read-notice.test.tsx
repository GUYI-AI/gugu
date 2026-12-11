import { ChatComposer } from '@gugu/session-ui/react/components'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { NoticeHost } from '@/components/NoticeHost'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { i18n } from '@/i18n'
import { dismissNotice } from '@/lib/notices'
import { queryClient } from '@/lib/replica'
import { useComposerSlashItems } from '@renderer/features/sessions/acp/use-composer-mentions'
import { InitialSessionField, type InitialSessionState } from '@renderer/features/sessions/session-config/initial-session-section'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import type { HarnessCatalogState } from '@main/core/agents/harness-model-catalog'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

const fixture = vi.hoisted(() => ({
  catalog: undefined as HarnessCatalogState | undefined,
  promptLibrary: [{ id: 'note', title: 'My saved note', prompt: 'Write the meeting notes' }],
}))
vi.mock('@renderer/lib/layout/navigation-provider', async original => ({ ...(await original<object>()), useNavigate: () => ({ navigate: vi.fn() }) }))
vi.mock('@renderer/lib/stores/use-agents', async original => ({ ...(await original<object>()), useAgents: () => ({ state: 'value', value: [] }) }))
vi.mock('@renderer/features/sessions/session-config/use-harness-model-options', () => ({
  useHarnessModelOptions: () => ({ options: {}, refresh: vi.fn(), state: fixture.catalog }),
}))
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({
  usePromptLibrary: () => ({ value: fixture.promptLibrary, overrides: {} }),
}))

const readyEmpty = { kind: 'ready', models: [], selected: null, efforts: [], selectedEffort: null } as const satisfies HarnessCatalogState
const readFailed = { kind: 'unavailable', reason: 'fixture-private-command-error', reasonCode: 'protocol' } as const satisfies HarnessCatalogState
const cases = [
  ['existing failure in English', false, 'en-US', readFailed, 'Could not read slash commands.'],
  ['new failure in Chinese', true, 'zh-CN', readFailed, '无法读取斜杠命令。'],
  ['existing valid empty', false, 'en-US', readyEmpty, null],
  ['new valid empty', true, 'en-US', readyEmpty, null],
  ['new loading', true, 'en-US', { kind: 'unknown' }, null],
] as const

function ExistingComposer() {
  const queryCommands = useComposerSlashItems({
    store: { session: null, commands: [] } as unknown as Parameters<typeof useComposerSlashItems>[0]['store'],
    promptLibrary: fixture.promptLibrary, promptOverrides: {}, translate: translateSessionMessage,
    providerId: 'codex', harnessCatalog: fixture.catalog!,
  })
  return <ChatComposer onSubmit={() => {}} queryCommands={queryCommands} />
}

function NewComposer() {
  const state = {
    providerKnown: true, modelKnown: true, provider: null, providerError: null, setProvider: vi.fn(),
    prompt: '', setPrompt: vi.fn(), setMentionContext: vi.fn(), issueContext: null, setIssueContext: vi.fn(),
    permissionMode: 'full-access', setPermissionMode: vi.fn(), autoApprove: true,
    model: null, setModel: vi.fn(), platformModels: [], platformModel: null, setPlatformModel: vi.fn(),
    platformNotice: null, harnessNotice: null, harnessNoticeDetail: null, engineOutdated: false,
    connectionPanel: null, effortOptions: null, effortOptionsForModel: () => null, effort: null,
    setEffort: vi.fn(), defaultEffort: null, sessionView: 'general', sessionViewOffered: false,
    sessionViewLock: null, machine: null, attachments: [], attachmentEditSeq: 0, setAttachments: vi.fn(),
    retryAttachment: vi.fn(), enqueueAttachments: vi.fn(), issueMentionContexts: {}, setIssueMentionContext: vi.fn(),
  } as unknown as InitialSessionState
  return <InitialSessionField state={state} includeIssueContextByDefault={false} onSubmit={vi.fn()} />
}

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  dismissNotice('slash-command-read:main')
  harness?.cleanup()
  harness = undefined
})

it.each(cases)('explains a failed command read without replacing prompts: %s', async (_name, create, locale, catalog, copy) => {
  fixture.catalog = catalog
  await page.viewport(1000, 700)
  await i18n.changeLanguage(locale)
  harness = createReactHarness()
  await renderWithAppProviders(harness, <QueryClientProvider client={queryClient}><SessionUiTheme theme="light"><SessionLocalizationProvider>
    <NoticeHost />
    {create ? <NewComposer /> : <ExistingComposer />}
  </SessionLocalizationProvider></SessionUiTheme></QueryClientProvider>, { contacts: {} })

  const editor = harness.container.querySelector<HTMLElement>('[contenteditable]')!
  await page.elementLocator(editor).click()
  await userEvent.keyboard('/')
  await until('the real slash query returned a previously saved prompt', () => document.body.textContent?.includes('My saved note') === true)
  expect(editor.textContent).toBe('/')
  if (!create) expect(document.body.textContent).toContain('/mcp')
  const notices = () => Array.from(document.querySelectorAll('[data-sonner-toast]'), toast => toast.textContent)
  if (copy) await until('the read failure has one localized notice, without raw details', notices, rows => rows.length === 1 && rows[0] === copy)
  else expect(notices()).toEqual([])
})
