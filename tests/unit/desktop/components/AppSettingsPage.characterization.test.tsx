// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppSettingsPage } from '@renderer/features/extensions/app-settings-page'
import type { AppSettingsForm } from '@renderer/features/extensions/app-settings-form'
import type { InstalledApps } from '@renderer/features/extensions/installed-extensions'
import type { Reading } from '@/lib/replica'
import { EXTENSION_API_VERSION, parseExtensionManifest } from '@shared/extensions/manifest'

const io = vi.hoisted(() => ({
  inventory: vi.fn<() => Reading<Pick<InstalledApps, 'mainTabOf' | 'appIcons'>>>(),
  opened: vi.fn<(request: { extensionId: string }) => Promise<{ success: boolean }>>(),
  navigate: vi.fn(),
  shell: vi.fn(),
  follow: vi.fn(),
  setDraft: vi.fn<(key: string, value: string) => void>(),
}))

vi.mock('@renderer/features/extensions/installed-extensions', () => ({ LOCAL_HOST: 'local', useInstalledApps: io.inventory }))
vi.mock('@renderer/features/extensions/app-dock', () => ({ openApp: vi.fn() }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { extensions: { openSettings: io.opened, setSettings: vi.fn() } } }))
vi.mock('@renderer/lib/layout/navigation-provider', () => ({ useNavigate: () => ({ navigate: io.navigate }) }))
vi.mock('@renderer/lib/open-shell-settings', () => ({ openShellSettings: io.shell }))
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key, locale: 'en' }),
}))
vi.mock('@/lib/guguLinks', () => ({ followLink: io.follow }))
vi.mock('@renderer/features/sessions/composer-drafts', () => ({
  NEW_SESSION_DRAFT_KEY: 'draft:new',
  composerDrafts: { set: io.setDraft },
}))
vi.mock('@renderer/features/extensions/app-settings-form', () => ({
  AppSettingsForm: ({ id, hidden, labelledBy }: ComponentProps<typeof AppSettingsForm>) =>
    <section role="tabpanel" id={id} hidden={hidden} aria-labelledby={labelledBy} data-testid="settings-panel" />,
}))

const manifest = parseExtensionManifest({
  id: 'notes', name: 'Notes', version: '1.0.0', apiVersion: EXTENSION_API_VERSION, defaultLocale: 'en',
  entry: 'index.html', examples: ['Summarize my notes'],
  contributes: { hostLinks: ['library:prompts', 'library:agents'] },
  settings: [{ key: 'enabled', type: 'boolean', title: 'Enabled' }],
})

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  io.inventory.mockReturnValue({ state: 'unknown' })
  io.opened.mockResolvedValue({ success: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  vi.unstubAllGlobals()
})

async function render(active: boolean) {
  await act(async () => { root.render(<AppSettingsPage manifest={manifest} active={active} />) })
}

function buttonById(id: string) {
  const element = container.querySelector<HTMLButtonElement>(`button[data-testid="${id}"]`)
  if (!element) throw new Error(`Missing button: ${id}`)
  return element
}

describe('AppSettingsPage', () => {
  it('only tells an App when the page becomes active and seeds the new task from its example', async () => {
    await render(false)
    expect(io.opened).not.toHaveBeenCalled()
    await render(true)
    await render(true)
    expect(io.opened).toHaveBeenCalledExactlyOnceWith({ extensionId: 'notes' })

    const example = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Summarize my notes')
    if (!example) throw new Error('Missing example')
    await act(async () => { example.click() })
    expect(io.setDraft).toHaveBeenCalledExactlyOnceWith('draft:new', 'Summarize my notes')
    expect(io.navigate).toHaveBeenCalledExactlyOnceWith('new-session')
  })

  it('moves focus and panel visibility with the tab arrow keys', async () => {
    await render(true)
    const [overview, settings] = container.querySelectorAll<HTMLButtonElement>('button[role=tab]')
    const panel = container.querySelector<HTMLElement>('[data-testid=settings-panel]')
    expect(overview.getAttribute('aria-selected')).toBe('true')
    expect(panel?.hidden).toBe(true)

    await act(async () => {
      overview.focus()
      overview.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(document.activeElement).toBe(settings)
    expect(settings.getAttribute('aria-selected')).toBe('true')
    expect(panel?.hidden).toBe(false)

    await act(async () => {
      settings.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(document.activeElement).toBe(overview)
    expect(panel?.hidden).toBe(true)
  })

  it('dispatches settings links, shelf links and the App management link to their respective owners', async () => {
    await render(true)
    await act(async () => {
      buttonById('app-settings-host-link-library:prompts').click()
      buttonById('app-settings-host-link-library:agents').click()
      buttonById('app-settings-manage').click()
    })
    expect(io.shell).toHaveBeenCalledExactlyOnceWith('prompts')
    expect(io.navigate).toHaveBeenCalledExactlyOnceWith('apps', { location: { tab: 'agents' } })
    expect(io.follow).toHaveBeenCalledExactlyOnceWith({ kind: 'app-detail', extensionId: 'notes' })
  })
})
