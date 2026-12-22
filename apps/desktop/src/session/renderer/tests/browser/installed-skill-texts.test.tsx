import { QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { queryClient } from '@/lib/replica'
import { InstalledManager } from '@renderer/features/apps/installed/InstalledManager'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@renderer/lib/stores/app-state'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import { until } from '../../../../../../../tests/support/awaitCondition'

// The mine row carries its text as `version`; the search matches it, not only the title.
const prompts = [{ id: 'p1', title: '发版说明', prompt: '把变更讲给用户听\n按列表分组' }]
const retryApps = vi.fn()

vi.mock('@renderer/features/apps/installed/use-installed-machines', () => ({
  useInstalledMachines: () => [{ id: 'local', label: 'This computer', isLocal: true, isOnline: true }],
}))
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({
  savePrompt: vi.fn(), deletePrompt: vi.fn(), overridePrompt: vi.fn(),
  usePromptLibrary: () => ({
    value: prompts, overrides: {}, isLoading: false, isSaving: false, error: null, hasData: true, reload: vi.fn(),
  }),
}))
// The Apps' installed state fails: their texts show an error row whose opening retries that read.
vi.mock('@renderer/features/apps/installed-apps', async original => {
  return { ...(await original<object>()), useInstalledApps: () => ({ state: 'error', error: new Error('no apps'), retry: retryApps }) }
})
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>()
  return { ...actual, rpc: { ...actual.rpc,
    agents: { ...actual.rpc.agents, listManagement: async () => [] },
    skillLibrary: { projects: async () => [], list: async () => [], readSkill: async () => '', appSkills: async () => [] },
  } }
})

async function renderPage() {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  onTestFinished(() => { root.unmount(); host.remove(); queryClient.clear() })
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <MarketShell tabs={null}><InstalledManager section="skills" place={{}} onPlace={vi.fn()} onOpenAgent={vi.fn()} onOpenApp={vi.fn()} /></MarketShell>
  </SessionLocalizationProvider></QueryClientProvider>)
  const mine = () => host.querySelector<HTMLElement>('[data-installed-id="mine:p1"]')
  await until('my text listed', () => !!mine())
  return { host, mine }
}

beforeEach(() => { retryApps.mockClear() })

it('searches a text by its body, not only its title', async () => {
  const { host, mine } = await renderPage()
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
  await userEvent.type(search, '按列表分组')
  await until('body match keeps the row', () => !!mine() && mine()!.offsetParent !== null)
  expect(mine()).not.toBeNull()
})

it("shows a retry row when the Apps' texts read fails and clicking it retries", async () => {
  const { host } = await renderPage()
  const failed = () => host.querySelector<HTMLElement>('[data-installed-id="app-text:error"]')
  await until('failed row in DOM', () => !!failed())
  // The App skills group is folded by default; a search unfolds every group that matches.
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
  await userEvent.type(search, 'app')
  await until('failed row visible', () => !!failed() && failed()!.offsetParent !== null)
  await userEvent.click(failed()!)
  expect(retryApps).toHaveBeenCalled()
})
