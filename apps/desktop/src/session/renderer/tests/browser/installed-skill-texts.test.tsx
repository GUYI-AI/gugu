import { QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { setLocalePreference } from '@/i18n'
import { followRendererSession, queryClient } from '@/lib/replica'
import { InstalledManager } from '@renderer/features/apps/installed/InstalledManager'
import { reloadPrompts } from '@renderer/features/library/prompts/use-prompt-library'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@renderer/lib/stores/app-state'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import { until } from '../../../../../../../tests/support/awaitCondition'

followRendererSession('SIGNED_IN', 'me')

type Text = { id: string; title: string; prompt: string }
const installed = vi.hoisted(() => ({ reading: {} as object }))
/** The account's texts as main answers them; `refused`: the one it will not delete. `most`: deletes out at one time. */
const account = vi.hoisted(() => ({ items: [] as Text[], refused: '', asked: [] as string[], out: 0, most: 0 }))
const listSkills = vi.hoisted(() => vi.fn(async (): Promise<object[]> => []))
const TEXTS: Text[] = [
  { id: 'notes', title: 'Release notes', prompt: 'Tell people what changed\nGroup it by feature' },
  { id: 'review', title: 'Review', prompt: 'Read the diff' },
  { id: 'standup', title: 'Standup', prompt: 'What moved since yesterday' },
]

vi.mock('@renderer/features/apps/installed/use-installed-machines', () => ({
  useInstalledMachines: () => [
    { id: 'local', label: 'This computer', isLocal: true, isOnline: true },
    { id: 'away', label: 'Office desktop', isLocal: false, isOnline: false },
  ],
}))
vi.mock('@/lib/shellIdentity', async original => ({ ...await original<object>(), useShellIdentity: () => ({ ownerId: 'me' }) }))
vi.mock('@renderer/features/apps/installed-apps', async original => ({
  ...(await original<object>()), useInstalledApps: () => installed.reading,
}))
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>()
  return { ...actual, rpc: { ...actual.rpc,
    agents: { ...actual.rpc.agents, listManagement: async () => [] },
    promptLibrary: {
      ...actual.rpc.promptLibrary,
      get: async () => ({ items: account.items, overrides: {} }),
      delete: async (id: string) => {
        account.asked.push(id)
        account.most = Math.max(account.most, ++account.out)
        await new Promise((done) => setTimeout(done, 20))
        account.out--
        if (id === account.refused) throw new Error('refused')
        account.items = account.items.filter((one) => one.id !== id)
        return { items: account.items, overrides: {} }
      },
    },
    skillLibrary: { projects: async () => [], list: listSkills, readSkill: async () => '', appSkills: async () => [] },
  } }
})

/** The page with its place kept, as the Apps page keeps it: the search box is drawn from it. */
function Page({ at }: { at: { deviceId?: string } }) {
  const [place, setPlace] = useState(at)
  return <MarketShell tabs={null}>
    <InstalledManager section="skills" place={place} onPlace={setPlace} onOpenAgent={vi.fn()} onOpenApp={vi.fn()} />
  </MarketShell>
}

async function renderPage(at: { deviceId?: string } = {}, expected = 2) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  onTestFinished(() => { root.unmount(); host.remove(); queryClient.clear() })
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider><Page at={at} /></SessionLocalizationProvider></QueryClientProvider>)
  const groups = () => [...host.querySelectorAll<HTMLElement>('.gg-installed-fold-toggle')]
  await until('the groups and the texts listed', () => groups().length === expected && groups()[0]!.textContent.includes('3'))
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-installed-id]')].map((row) => row.dataset.installedId)
  return { host, groups, rows }
}

const button = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((one) => (one.ariaLabel ?? one.textContent) === name)

beforeEach(() => {
  setLocalePreference('en-US')
  Object.assign(account, { items: TEXTS, refused: '', asked: [], out: 0, most: 0 })
  reloadPrompts()
  listSkills.mockReset().mockResolvedValue([])
  installed.reading = { state: 'value', value: { appPrompts: [] } }
})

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

it("keeps the person's own texts, to edit and to add to, while the picked device is offline", async () => {
  const { host, groups, rows } = await renderPage({ deviceId: 'away' }, 1)
  expect(groups()[0]!.textContent).toContain('My prompts')
  expect(host.querySelector('[data-testid="machine-connection-empty"]')).not.toBeNull()
  expect(listSkills).not.toHaveBeenCalled()
  expect(button(host, 'New prompt')!.disabled).toBe(false)
  expect(groups()[0]!.textContent).toContain('3 prompts')
  // Writing a prompt is the account's, so it is offered here too; a folder can only be picked for this computer.
  await userEvent.click(button(host, 'Add skill')!)
  const item = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((one) => one.textContent === name)
  await until('both ways to add', () => !!item('Add prompt') && !!item('Add skill from folder'))
  expect(item('Add prompt')!.getAttribute('aria-disabled')).not.toBe('true')
  expect(item('Add skill from folder')!.getAttribute('aria-disabled')).toBe('true')
  await userEvent.keyboard('{Escape}')
  await userEvent.click(groups()[0]!)
  await until('the texts', () => rows().join() === 'mine:notes,mine:review,mine:standup')
  expect(host.querySelector<HTMLButtonElement>('[data-installed-id="mine:notes"]')!.disabled).toBe(false)
  await userEvent.fill(host.querySelector<HTMLInputElement>('input[type="search"]')!, 'yesterday')
  await until('the search reads them too', () => rows().join() === 'mine:standup')
})

it("keeps the person's own texts when the device's skills cannot be read", async () => {
  listSkills.mockRejectedValue(new Error('no library'))
  const { host, groups } = await renderPage({}, 1)
  await until('the failed read is said', () => !!host.textContent?.includes('Could not read installed items'))
  expect(groups()[0]!.textContent).toContain('My prompts')
})

it('removes several one after another; one that fails stays listed and selected, the rest go', async () => {
  account.refused = 'review'
  const { host, groups, rows } = await renderPage({}, 1)
  await userEvent.click(button(host, 'Manage')!)
  await userEvent.click(groups()[0]!)
  await until('the texts', () => rows().length === 3)
  for (const id of ['notes', 'review', 'standup']) await userEvent.click(host.querySelector(`[data-installed-id="mine:${id}"]`)!)
  await userEvent.click(button(host, 'Uninstall')!)
  await until('asked first', () => !!button(document.body, 'Confirm uninstall'))
  await userEvent.click(button(document.body, 'Confirm uninstall')!)
  await until('all three were tried', () => account.asked.length === 3 && account.out === 0)
  await until('only the failed one is left', () => rows().join() === 'mine:review')
  expect(account.asked).toEqual(['notes', 'review', 'standup'])
  expect(account.most).toBe(1)
  await until('and still selected', () => host.querySelector('[data-installed-id="mine:review"]')!.getAttribute('aria-pressed') === 'true'
    && !button(host, 'Uninstall')!.disabled)
})
