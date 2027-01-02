// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SurfaceShownContext } from '@/lib/retainedSurface'
import { FileStorageDashboard } from '@/components/settings/FileStorageDashboard'
import { markFileStorage, readFileStorageOverview, type FileStorageOverview } from '@/lib/fileStorage'
import { useMobileShell } from '@/hooks/useMobileShell'
import { useResourcePricing } from '@/lib/usage/useResourcePricing'
import { clickElement, createNode, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

vi.mock('@/lib/fileStorage', () => ({
  readFileStorageOverview: vi.fn(),
  markFileStorage: vi.fn(),
}))

const readOverview = vi.mocked(readFileStorageOverview)
vi.mock('@/hooks/useMobileShell', async original => ({ ...await original<object>(), useMobileShell: vi.fn() }))
vi.mock('@/lib/usage/useResourcePricing', () => ({ useResourcePricing: vi.fn() }))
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
const quota = (reserved: number) => ({ data: { group_id: null, evaluated_at: '2032-07-08T12:00:00Z', expires_at: null,
  items: [{ key: 'storage_bytes', label: 'Storage', unit: 'bytes', used: overview.total_bytes, reserved,
    limit: 5200, resets_at: null, shared: false, warning: false, observe_only: false, overage: 0, message: null }] }, error: null })
beforeEach(() => {
  ui = createReactHarness()
  readOverview.mockReset()
  vi.mocked(markFileStorage).mockReset()
  vi.mocked(useMobileShell).mockReturnValue(false)
  vi.mocked(useResourcePricing).mockReturnValue(null)
  rpc.mockReset().mockResolvedValue(quota(0))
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

it.each([null, 'https://example.invalid/pricing'])('counts held space once without a second caption, with pricing %s', async pricing => {
  vi.mocked(useResourcePricing).mockReturnValue(pricing)
  readOverview.mockResolvedValue(overview)
  rpc.mockResolvedValue(quota(2600))
  await render()
  await waitForCondition(() => !!element('file-storage-usage')?.querySelector('[role="status"]'), 'full storage')
  const usage = element('file-storage-usage')!
  const last = element('file-storage-bar-kept')!
  expect(Number(last.getAttribute('x')) + Number(last.getAttribute('width'))).toBeCloseTo(1000)
  expect(usage.textContent).not.toMatch(/预留|reserved/i)
  expect(usage.querySelector('[role="status"] a')?.getAttribute('href') ?? null).toBe(pricing)
  await clickElement(element<HTMLButtonElement>('file-storage-clean')!)
  await waitForCondition(() => !!document.querySelector('[data-testid="file-storage-clean-confirm"]'), 'file cleanup confirmation')
  const temporary = document.querySelector<HTMLInputElement>('[data-testid="file-storage-clean-temporary"]')!
  const confirm = document.querySelector<HTMLButtonElement>('[data-testid="file-storage-clean-go"]')!
  expect(temporary.checked).toBe(true)
  await clickElement(temporary)
  expect(confirm.disabled).toBe(true)
  await clickElement(temporary)
  expect(confirm.disabled).toBe(false)
  expect(markFileStorage).not.toHaveBeenCalled()
})

it('keeps the phone storage rules in a closed sheet until requested, with one label and the notice after the legend', async () => {
  vi.mocked(useMobileShell).mockReturnValue(true)
  readOverview.mockResolvedValue(overview)
  rpc.mockResolvedValue(quota(2600))
  await render()
  await waitForCondition(() => !!element('file-storage-usage')?.querySelector('[role="status"]'), 'phone storage status')
  const meter = element('file-storage-usage')!
  const note = meter.querySelector('[role="status"]')!
  expect(meter.querySelectorAll('.gg-phone-file-label, .gg-phone-file-caption')).toHaveLength(1)
  expect(note.previousElementSibling).toBe(meter.querySelector('.gg-phone-file-legend'))
  expect(note.classList.contains('row-start-7')).toBe(true)
  expect(note.querySelector('a')).toBeNull()
  const sheet = () => document.querySelector<HTMLElement>('[data-testid="file-storage-rules-sheet"]')
  expect(sheet()).toBeNull()
  expect(meter.querySelector('.gg-phone-settings-info-body')).toBeNull()
  await clickElement(element<HTMLButtonElement>('file-storage-rules-open')!)
  await waitForCondition(() => !!sheet()?.querySelector('.gg-phone-settings-info-body'), 'storage rules sheet')
  expect(sheet()?.getAttribute('data-sheet-mobile')).toBe('true')
  await clickElement(sheet()!.querySelector<HTMLButtonElement>('[data-testid="file-storage-rules-close"]')!)
  await waitForCondition(() => sheet() === null, 'closed storage rules')
  expect(element('file-storage-usage')?.querySelector('[role="status"]')).toBe(note)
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

function onlyKept(gib: number, count: number): FileStorageOverview {
  const bytes = Math.round(gib * 1024 ** 3)
  return { ...overview, total_bytes: bytes, count, expiring: [], classes: { temporary: { bytes: 0, count: 0 }, kept: { bytes, count } } }
}

it.each(['missing', 'unlimited', 'zero'] as const)('never fills a capacity meter without a positive limit (%s)', async mode => {
  const data = quota(0).data
  const items = mode === 'missing' ? [] : [{ ...data.items[0]!, used: onlyKept(3.4, 2211).total_bytes, limit: mode === 'zero' ? 0 : null }]
  rpc.mockResolvedValue({ data: { ...data, items }, error: null })
  readOverview.mockResolvedValue(onlyKept(3.4, 2211))
  await render()
  await waitForCondition(() => element('file-storage-total')?.textContent?.includes('3.4 GB') === true && rpc.mock.calls.length > 0, 'storage usage')
  if (mode !== 'missing') await waitForCondition(() => !!element('file-storage-total')?.textContent?.includes(' / '), 'quota loaded')
  expect(element('file-storage-usage')?.querySelector('.gg-phone-file-bar')).toBeNull()
  expect(element('file-storage-legend-kept')!.textContent).toContain('3.4 GB')
  expect(element<HTMLButtonElement>('file-storage-clean')!.disabled).toBe(true)
  expect(!!element('file-storage-usage')?.querySelector('[role="status"]')).toBe(mode === 'zero')
})

it('rereads file counts as well as quota on returning to a retained storage page', async () => {
  const show = (value: boolean) => renderWithAppProviders(ui, createNode(SurfaceShownContext.Provider, { value }, createNode(FileStorageDashboard)))
  rpc.mockResolvedValue({ data: { ...quota(0).data, items: [] }, error: null })
  readOverview.mockResolvedValue(onlyKept(3.4, 2211))
  await show(true)
  await waitForCondition(() => element('file-storage-total')?.textContent?.includes('3.4 GB') === true, 'initial usage')
  await show(false)
  readOverview.mockResolvedValue(onlyKept(1.4, 1000))
  await show(true)
  await waitForCondition(() => element('file-storage-total')?.textContent?.includes('1.4 GB') === true, 'updated usage')
  expect(element('file-storage-legend-kept')!.textContent).toContain('1.4 GB')
  expect(element('file-storage-usage')!.textContent).toContain('1000')
  expect(markFileStorage).not.toHaveBeenCalled()
})
