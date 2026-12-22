import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { setLocalePreference } from '@/i18n'
import { queryClient } from '@/lib/replica'
import { InstalledManager } from '@renderer/features/apps/installed/InstalledManager'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@renderer/lib/stores/app-state'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import { until } from '../../../../../../../tests/support/awaitCondition'

const installed = vi.hoisted(() => ({ reading: {} as object }))

vi.mock('@renderer/features/apps/installed/use-installed-machines', () => ({
  useInstalledMachines: () => [{ id: 'local', label: 'This computer', isLocal: true, isOnline: true }],
}))
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({
  savePrompt: vi.fn(), deletePrompt: vi.fn(), overridePrompt: vi.fn(),
  usePromptLibrary: () => ({
    value: [
      { id: 'notes', title: 'Release notes', prompt: 'Tell people what changed\nGroup it by feature' },
      { id: 'review', title: 'Review', prompt: 'Read the diff' },
    ],
    overrides: {}, isLoading: false, isSaving: false, error: null, hasData: true, reload: vi.fn(),
  }),
}))
vi.mock('@renderer/features/apps/installed-apps', async original => ({
  ...(await original<object>()), useInstalledApps: () => installed.reading,
}))
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>()
  return { ...actual, rpc: { ...actual.rpc,
    agents: { ...actual.rpc.agents, listManagement: async () => [] },
    skillLibrary: { projects: async () => [], list: async () => [], readSkill: async () => '', appSkills: async () => [] },
  } }
})

/** The page with its place kept, as the Apps page keeps it: the search box is drawn from it. */
function Page() {
  const [place, setPlace] = useState({})
  return <MarketShell tabs={null}>
    <InstalledManager section="skills" place={place} onPlace={setPlace} onOpenAgent={vi.fn()} onOpenApp={vi.fn()} />
  </MarketShell>
}

async function renderPage() {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  onTestFinished(() => { root.unmount(); host.remove(); queryClient.clear() })
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider><Page /></SessionLocalizationProvider></QueryClientProvider>)
  const groups = () => [...host.querySelectorAll<HTMLElement>('.gg-installed-fold-toggle')]
  await until('both groups listed', () => groups().length === 2)
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-installed-id]')].map((row) => row.dataset.installedId)
  return { host, groups, rows }
}

beforeEach(() => { setLocalePreference('en-US') })

it("finds a text by any line of its body, the person's own and an App's, and leaves the others out", async () => {
  installed.reading = { state: 'value', value: { appPrompts: [
    { key: 'desk/plan', appName: 'Desk', title: 'Plan', prompt: 'List the work\nMark what blocks', otherTitles: [] },
  ] } }
  const { host, rows } = await renderPage()
  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!
  await userEvent.fill(search, 'group it BY')
  await until('only the text with those words', () => rows().join() === 'mine:notes')
  await userEvent.fill(search, 'what blocks')
  await until("only the App's text with those words", () => rows().join() === 'app-text:desk/plan')
  await userEvent.fill(search, 'review')
  await until('a title still matches', () => rows().join() === 'mine:review')
})

it("says the Apps' texts could not be read, and clicking that row reads them again", async () => {
  const retry = vi.fn(async () => {})
  installed.reading = { state: 'error', error: new Error('no apps'), retry }
  const { host, groups } = await renderPage()
  await userEvent.click(groups()[1]!)
  const failed = () => host.querySelector<HTMLElement>('[data-installed-id="app-text:error"]')
  await until('the failed row', () => !!failed())
  expect(failed()!.textContent).toContain("Couldn't read the skills Apps bring")
  expect(failed()!.textContent).toContain('Retry')
  expect(retry).not.toHaveBeenCalled()
  await userEvent.click(failed()!)
  expect(retry).toHaveBeenCalledOnce()
})
