// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FileStorageDashboard } from '@/components/settings/FileStorageDashboard'
import { readFileStorageOverview, type FileStorageOverview } from '@/lib/fileStorage'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

vi.mock('@/lib/fileStorage', () => ({
  readFileStorageOverview: vi.fn(),
  markFileStorage: vi.fn(),
}))

const readOverview = vi.mocked(readFileStorageOverview)
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', async (original) => ({ ...await original<object>(), chatDb: { rpc } }))
const overview: FileStorageOverview = {
  total_bytes: 2600,
  count: 6,
  expiring_7d_bytes: 0,
  classes: { temporary: { bytes: 1800, count: 4 }, kept: { bytes: 800, count: 2 } },
  groups: [],
  expiring: ['foxtrot', 'alpha', 'echo', 'bravo', 'delta', 'charlie'].map((name, index): FileStorageOverview['expiring'][number] => ({
    chat_id: 'group-storage',
    expires_at: `2099-01-0${index + 1}T00:00:00Z`,
    bytes: (index + 1) * 100,
    class: 'temporary',
    item_id: name,
    file_name: `${name}.txt`,
  })),
  machines: [],
  expiry: null,
}

let ui: ReturnType<typeof createReactHarness>
beforeEach(() => {
  ui = createReactHarness()
  readOverview.mockReset()
  rpc.mockReset().mockResolvedValue({ data: { group_id: null, evaluated_at: '2032-07-08T12:00:00Z', expires_at: null,
    items: [{ key: 'storage_bytes', label: 'Storage', unit: 'bytes', used: overview.total_bytes, reserved: 0,
      limit: 5200, resets_at: null, shared: false, warning: false, observe_only: false, overage: 0, message: null }] }, error: null })
})
afterEach(() => ui.cleanup())

const render = () => renderWithAppProviders(ui, createNode(FileStorageDashboard))
const element = <T extends HTMLElement>(testId: string) => ui.container.querySelector<T>(`[data-testid="${testId}"]`)
const names = () => [...ui.container.querySelectorAll('[data-testid="file-storage-file"] [data-field="name"]')].map((cell) => cell.textContent)

it('claims only file storage and leaves the unused part of the bar empty', async () => {
  readOverview.mockResolvedValue(overview)
  await render()
  await waitForCondition(() => element('file-storage-total')?.textContent?.includes(' / ') === true, 'the storage limit')
  expect(rpc).toHaveBeenCalledWith('resource_usage', { p_group: null, p_scope: 'personal', p_claim: true, p_keys: ['storage_bytes'] })
  const last = element('file-storage-bar-kept')!
  expect(Number(last.getAttribute('x')) + Number(last.getAttribute('width'))).toBeCloseTo(500)
})

it('sorts expiring files before applying the five-row limit and preserves that order when expanded', async () => {
  readOverview.mockResolvedValue(overview)
  await render()
  await waitForCondition(() => names().length === 5, 'the expiring files')
  expect(names()).toEqual(['foxtrot.txt', 'alpha.txt', 'echo.txt', 'bravo.txt', 'delta.txt'])

  const sort = element<HTMLButtonElement>('file-storage-sort-name')!
  await clickElement(sort)
  expect(sort.closest('th')?.getAttribute('aria-sort')).toBe('ascending')
  expect(names()).toEqual(['alpha.txt', 'bravo.txt', 'charlie.txt', 'delta.txt', 'echo.txt'])
  await clickElement(element<HTMLButtonElement>('file-storage-show-all')!)
  expect(names()).toEqual(['alpha.txt', 'bravo.txt', 'charlie.txt', 'delta.txt', 'echo.txt', 'foxtrot.txt'])

  await clickElement(sort)
  expect(sort.closest('th')?.getAttribute('aria-sort')).toBe('descending')
  expect(names()).toEqual(['foxtrot.txt', 'echo.txt', 'delta.txt', 'charlie.txt', 'bravo.txt', 'alpha.txt'])
})

it('shows a read failure and renders the overview after retry', async () => {
  readOverview.mockRejectedValueOnce(new Error('Cannot load cloud storage')).mockResolvedValueOnce(overview)
  await render()
  await waitForCondition(() => ui.container.textContent?.includes('Cannot load cloud storage') === true, 'the failed read')
  expect(element('file-storage-dashboard')).toBeNull()

  await clickElement(ui.container.querySelector('button')!)
  await waitForCondition(() => element('file-storage-dashboard') !== null, 'the recovered overview')
  expect(ui.container.textContent).not.toContain('Cannot load cloud storage')
  expect(readOverview).toHaveBeenCalledTimes(2)
})
