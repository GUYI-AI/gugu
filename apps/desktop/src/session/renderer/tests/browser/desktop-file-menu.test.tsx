import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { userEvent } from 'vitest/browser'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import type { FileOption, FilePick } from '../../../../../shared/chat-file-actions'
import { DesktopFileMenu } from '@/components/chat/DesktopFileMenu'
import { Download, Reply } from '@/lib/icons'
import { Menu } from '@/components/ui/Menu'
import '@/styles/tokens.css'
import '@renderer/index.css'

const request = vi.hoisted(() => vi.fn<(pick?: FilePick | 'menu') => Promise<FileOption[]>>())
vi.mock('@/lib/fileAccess', async original => ({ ...(await original<object>()), desktopFileOptions: () => request }))

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); vi.unstubAllGlobals(); request.mockReset() })

async function openMenu(id: string) {
  harness = createReactHarness()
  vi.stubGlobal('electronAPI', {})
  await renderWithAppProviders(harness, <Menu x={20} y={20} onClose={() => {}} ariaLabel="File">
    <DesktopFileMenu source={{ kind: 'item', itemId: id }} items={[
      { key: 'reply', label: 'Reply', icon: Reply }, { key: 'download', label: 'Download', icon: Download },
    ]} />
  </Menu>)
}

const find = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
const rowOrder = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'), row => row.dataset.testid)

it('shows Reply immediately and keeps its position while the file is checked', async () => {
  const pending = Promise.withResolvers<FileOption[]>()
  request.mockReturnValueOnce(pending.promise).mockResolvedValue([])
  await openMenu('clip')
  await until('checking file', () => request.mock.calls.length > 0)
  expect(request.mock.calls).toEqual([['menu']])
  expect(find('message-action-reply')?.textContent).toContain('Reply')
  expect(find('file-reveal')?.getAttribute('aria-disabled')).toBe('true')
  const rows = rowOrder()
  expect(rows).toEqual(['message-action-reply', 'file-open-with', 'file-reveal', 'file-copy', 'file-download'])
  // The caller's rows and the file's are one row: every icon sits in the same slot.
  expect(document.querySelectorAll('[role="menuitem"] > .gg-menu-item-icon')).toHaveLength(rowOrder().length)
  const pick = { action: 'reveal', sha: 'a'.repeat(64) } as const
  await act(async () => pending.resolve([{ label: 'Show in Finder', pick }]))
  await until('reveal enabled', () => find('file-reveal')?.getAttribute('aria-disabled') !== 'true')
  expect(rowOrder()).toEqual(rows)
  await act(async () => find('file-reveal')!.click())
  expect(request).toHaveBeenLastCalledWith(pick)
})

it('asks for programs on submenu intent and passes the selected revision to the host', async () => {
  const pick = { action: 'open', sha: 'b'.repeat(64), handler: 'player' } as const
  const pending = Promise.withResolvers<FileOption[]>()
  request.mockResolvedValueOnce([{ label: 'Download', pick: { action: 'download', sha: pick.sha } }])
    .mockReturnValueOnce(pending.promise).mockResolvedValue([])
  await openMenu('movie')
  await until('main menu', () => !!find('file-open-with') && request.mock.calls.length > 0)
  expect(request.mock.calls).toEqual([['menu']])
  await userEvent.click(find('file-open-with')!)
  await until('programs requested', () => request.mock.calls.length === 2)
  expect(find('message-action-reply')).not.toBeNull()
  await act(async () => pending.resolve([{ label: 'Open With', choices: [{ label: 'Player', pick }] }]))
  const player = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(row => row.textContent === 'Player')
  await until('programs ready', () => !!player())
  await act(async () => player()!.click())
  expect(request).toHaveBeenLastCalledWith(pick)
})

it('keeps the ordinary download on an unavailable file without enabling local commands', async () => {
  request.mockResolvedValueOnce([])
  await openMenu('removed')
  await until('message actions available', () => !!find('message-action-reply'))
  expect(find('file-reveal')?.getAttribute('aria-disabled')).toBe('true')
  expect(find('file-copy')?.getAttribute('aria-disabled')).toBe('true')
  expect(document.querySelector('[data-unknown]')).toBeNull()
  expect(find('file-download')?.textContent).toContain('Download')
  expect(find('message-action-download')).toBeNull()
})

it('reuses the same revision across menu opens and keeps native icons with their choices', async () => {
  const sha = 'c'.repeat(64)
  const label = 'Google Chrome for Testing'
  const pick = { action: 'open', sha, handler: 'chrome-testing' } as const
  const icon = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  request.mockImplementation(async op => op === 'menu'
    ? [{ label: 'Download', pick: { sha, action: 'download' } }]
    : [{ label: 'Open With', choices: [{ label, pick, icon }] }])
  for (let i = 0; i < 2; i++) {
    if (i) harness.cleanup({ keepReads: true })
    await openMenu('same-image')
    await until('file action resolved', () => !!find('file-open-with'))
    await userEvent.click(find('file-open-with')!)
    const app = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(row => row.textContent === label)
    await until('application with icon', () => !!app()?.querySelector('img'))
    expect(app()!.querySelector('img')!.getAttribute('src')).toBe(icon)
    expect(request.mock.calls.filter(([op]) => op === undefined)).toHaveLength(1)
  }
})
