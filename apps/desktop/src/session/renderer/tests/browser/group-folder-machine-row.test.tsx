import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { setLocalePreference } from '@/i18n'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { ProjectFolderCard, type FolderCardMachine } from '@renderer/features/projects/components/main-panel/project-folder-card'
import type { ProjectFoldersState } from '@renderer/features/projects/components/main-panel/project-folders'
import type { CanonicalPath } from '@gugu/session-shared/canonical-path'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

vi.mock('@renderer/lib/stores/app-state', async (original) => ({ ...(await original<typeof import('@renderer/lib/stores/app-state')>()), sidebarStore: { placement: { entries: new Map() } } }))
vi.mock('@renderer/lib/chat/sender-avatar', () => ({
  senderAvatarUrl: () => null,
  senderAvatarChanges: { get: () => 0, subscribe: () => () => {} },
}))

const ROOT = { workspaceId: 'ws-root', projectId: 'p1', kind: 'root' as const, path: '/www/work' as CanonicalPath, branch: null, sessionIds: [], attachedAt: null, offline: false, deviceId: null }
const state: ProjectFoldersState = {
  folders: [ROOT], loadError: false, unanswered: [], chosen: ROOT, fresh: undefined,
  choose: vi.fn(), reload: vi.fn(), attach: vi.fn(), detach: vi.fn(),
}
const NAMES = ['gpu', 'thinkpad', 'wenclaude', 'juma4', 'ali-bj1-rc5', 'ali-bj1-rc3', 'mac1', 'd22', 'my-laptop', 'usvps24', 'juma5', 'win-dev']
// Offline ones are listed first here: the card must still put them last.
const machinesOf = (count: number): Record<string, FolderCardMachine> => Object.fromEntries(NAMES.slice(0, count)
  .map((label, index) => [label, { label, kind: 'server' as const, online: count < 12 || index < 10 }]))

const chips = () => [...document.querySelectorAll<HTMLElement>('[data-testid="project-folder-machines"] > .gg-folder-chip')]
const shownChips = () => chips().filter((chip) => getComputedStyle(chip).visibility !== 'hidden' && !chip.hasAttribute('data-folded'))
const more = () => document.querySelector<HTMLElement>('[data-testid="project-folder-machines-more"]')

// Real Chromium layout: the row is fitted by its ResizeObserver, so read it after a frame.
describe('group folder card machine row', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(async () => {
    await page.viewport(900, 700)
    setLocalePreference('en-US')
    container = document.createElement('div')
    container.style.width = '560px'
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    root.unmount()
    container.remove()
  })

  async function mount(count: number) {
    const machines = machinesOf(count)
    // Offline first in the input order.
    const order = Object.keys(machines).sort((a, b) => Number(machines[a]!.online) - Number(machines[b]!.online))
    root.render(<SessionLocalizationProvider>
      <ProjectFolderCard projectId="p1" projectName="work" folders={state}
        header={{ avatar: null, title: 'work', agentCount: 0, runningCount: 0 }}
        machines={order} machineOf={(id) => machines[id!]!}
        attachMachines={[]} onAttach={vi.fn()} onDropFolder={vi.fn()} />
    </SessionLocalizationProvider>)
    await vi.waitFor(() => expect(chips()).toHaveLength(count))
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)))
  }

  it('shows every machine when they fit, with no +N', async () => {
    await mount(3)
    expect(shownChips().map((chip) => chip.textContent)).toEqual(['gpu', 'thinkpad', 'wenclaude'])
    expect(more()).toBeNull()
  })

  it('keeps twelve machines on one row, folds the rest into +N with offline ones first, and lists all of them', async () => {
    await mount(12)
    const shown = shownChips()
    const tops = new Set([...shown, more()!].map((element) => Math.round(element.getBoundingClientRect().top)))
    expect(tops.size).toBe(1)
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.length).toBeLessThan(12)
    expect(Number(more()!.textContent!.slice(1)) + shown.length).toBe(12)
    expect(shown.map((chip) => chip.textContent)).toEqual(NAMES.slice(0, shown.length))
    const row = document.querySelector<HTMLElement>('[data-testid="project-folder-machines"]')!.getBoundingClientRect()
    expect(more()!.getBoundingClientRect().right).toBeLessThanOrEqual(row.right + 0.5)

    more()!.click()
    const list = await vi.waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-testid="project-folder-machines-list"]')
      expect(element).not.toBeNull()
      return element!
    })
    expect(list.textContent).toContain('12 devices')
    expect(list.textContent).toContain('10 online')
    const rows = [...list.querySelectorAll(':scope > div')].slice(1).map((row) => row.textContent)
    expect(rows).toEqual([...NAMES.slice(0, 10).map((name) => `${name}Online`), 'juma5Offline', 'win-devOffline'])
    // Opening the list does not spread the card.
    expect(document.querySelector('.gg-folder-card.is-open')).toBeNull()
  })
})
