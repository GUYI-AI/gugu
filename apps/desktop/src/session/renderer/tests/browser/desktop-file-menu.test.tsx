import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import type { FileOption, FilePick } from '../../../../../shared/chat-file-actions'
import { DesktopFileMenu, otherFileActions } from '@/components/chat/DesktopFileMenu'
import { Menu, MenuItem } from '@/components/ui/Menu'
import '@/styles/tokens.css'
import '@renderer/index.css'

const request = vi.hoisted(() => vi.fn<(pick?: FilePick) => Promise<FileOption[]>>())
vi.mock('@/lib/fileAccess', async original => ({ ...(await original<object>()), desktopFileOptions: () => request }))

let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); vi.unstubAllGlobals(); request.mockReset() })

async function openMenu(id: string) {
  harness = createReactHarness()
  vi.stubGlobal('electronAPI', {})
  await renderWithAppProviders(harness, <Menu x={20} y={20} onClose={() => {}} ariaLabel="File">
    <DesktopFileMenu source={{ kind: 'item', itemId: id }}>
      <MenuItem data-testid="reply">Reply</MenuItem>
    </DesktopFileMenu>
  </Menu>)
}

it('keeps live targets out of the way until the file and message actions have their final order', async () => {
  const pending = Promise.withResolvers<FileOption[]>()
  request.mockReturnValueOnce(pending.promise).mockResolvedValue([])
  await openMenu('clip')
  await until('resolving file', () => !!document.querySelector('[data-unknown]'))
  expect(document.querySelector('[data-testid="reply"]')).toBeNull()
  const items = [{ key: 'download' }, { key: 'reply' }]
  expect(otherFileActions({ kind: 'item', itemId: 'clip' }, items)).toEqual([{ key: 'reply' }])
  expect(otherFileActions(undefined, items)).toBe(items)
  const pick = { action: 'reveal', sha: 'a'.repeat(64) } as const
  await act(async () => pending.resolve([{ label: 'Show in Finder', pick }]))
  await until('menu ready', () => !!document.querySelector('[data-testid="reply"]'))
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  expect(rows.map(row => row.dataset.testid)).toEqual(['file-reveal', 'reply'])
  await act(async () => rows[0]!.click())
  expect(request).toHaveBeenLastCalledWith(pick)
})

it('keeps message actions on an unavailable file without offering a system action', async () => {
  request.mockResolvedValueOnce([])
  await openMenu('removed')
  await until('message actions available', () => !!document.querySelector('[data-testid="reply"]'))
  expect(document.querySelector('[data-testid="file-reveal"]')).toBeNull()
  expect(document.querySelector('[data-unknown]')).toBeNull()
})
