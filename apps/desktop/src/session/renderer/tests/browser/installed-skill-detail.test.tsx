import { QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { followRendererSession, queryClient } from '@/lib/replica'
import { InstalledManager } from '@renderer/features/apps/installed/InstalledManager'
import { MarketShell } from '@renderer/features/apps/panel/market-rail'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@renderer/lib/stores/app-state'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import { until } from '../../../../../../../tests/support/awaitCondition'

followRendererSession('SIGNED_IN', 'me')

const readSkill = vi.hoisted(() => vi.fn())
vi.mock('@renderer/features/apps/installed/use-installed-machines', () => ({
  useInstalledMachines: () => [{ id: 'local', label: 'This computer', isLocal: true, isOnline: true }],
}))
vi.mock('@renderer/lib/ipc', async original => {
  const actual = await original<typeof import('@renderer/lib/ipc')>()
  return { ...actual, rpc: { ...actual.rpc,
    agents: { ...actual.rpc.agents, listManagement: async () => [] },
    skillLibrary: {
      projects: async () => [], list: async () => [], readSkill,
      appSkills: async () => [{ name: 'office', dir: '/office', description: 'Edit a spreadsheet.', extensionId: 'suite', app: 'Suite' }],
    },
  } }
})

it.each(['---', '--- # end of metadata'])('keeps the opening instructions and body rule after %s', async (closing) => {
  readSkill.mockResolvedValue([
    '\uFEFF---\r\nname: office\r\ndescription: >-\r\n  Edit a spreadsheet.', closing,
    '', 'Send as\npills.  \nNew line.', '', '[Docs](https://example.org/guide)', '', '```js\nuseOffice()\n```',
    '', '---', '', '<em>As text</em>',
  ].join('\r\n'))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  onTestFinished(() => { root.unmount(); host.remove(); queryClient.clear() })
  const onOpenApp = vi.fn()
  root.render(<QueryClientProvider client={queryClient}><SessionLocalizationProvider>
    <MarketShell tabs={null}><InstalledManager section="skills" place={{}} onPlace={vi.fn()} onOpenAgent={vi.fn()} onOpenApp={onOpenApp} /></MarketShell>
  </SessionLocalizationProvider></QueryClientProvider>)
  const entry = () => host.querySelector<HTMLElement>('[data-installed-id="app:suite:office"]')
  // Every group is folded at first: My prompts, then the App skills.
  const groups = () => host.querySelectorAll<HTMLElement>('.gg-installed-fold-toggle')
  await until('both groups listed', () => groups().length === 2)
  await userEvent.click(groups()[1]!)
  await until('office in the app list', () => !!entry())
  await userEvent.click(entry()!)
  await until('skill body', () => !!host.querySelector('.gg-md p'))
  const view = host.querySelector<HTMLElement>('[data-testid="skill-file-view"]')!
  const body = view.querySelector<HTMLElement>('.gg-md')!
  expect(readSkill).toHaveBeenCalledWith('/office', undefined)
  expect.soft(body.querySelectorAll('p br')).toHaveLength(1)
  expect.soft(body.querySelector('pre code')?.textContent?.trim()).toBe('useOffice()')
  expect.soft(body.querySelector('hr')).not.toBeNull()
  expect.soft(body.textContent).not.toContain('Edit a spreadsheet.')
  expect.soft(view.textContent).not.toContain('text/markdown')
  expect.soft(view.querySelector('header')?.textContent).toContain('office')
  expect.soft(view.querySelector('header')?.textContent).toContain('Edit a spreadsheet.')
  expect(body.querySelector('a')?.getAttribute('href')).toBe('https://example.org/guide')
  expect(body.querySelector('em')).toBeNull()
  await userEvent.click(view.querySelector<HTMLElement>('.gg-installed-skill-meta button')!)
  expect(onOpenApp).toHaveBeenCalledWith('suite', undefined)
  expect(host.querySelector('.mk-back')).not.toBeNull()
  await userEvent.click(host.querySelector<HTMLElement>('.mk-back')!)
  await until('back to the list', () => !!entry())
})
