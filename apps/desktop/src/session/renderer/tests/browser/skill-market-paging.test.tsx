import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import type { Device } from '@gugu/core/shared/types/chat'
import type { LibrarySkill } from '@shared/skill-library'
import { queryClient } from '@/lib/replica'
import { PhoneSkillInstalled, PhoneSkillMarket } from '@/mobile/market/PhoneSkillMarket'
import { SkillMarket, SkillPage } from '@renderer/features/apps/skill-market/SkillMarket'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { marketSkillDetail, skillPlace } from '@renderer/features/apps/skill-market/skill-market'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@renderer/features/apps/panel/app-store.css'
import '@/components/settings/mobile-app-market.css'

const said = vi.hoisted(() => [] as { tier?: string; title?: unknown; description?: unknown }[])
vi.mock('@/lib/notices', async original => ({ ...await original<object>(), notify: (notice: object) => said.push(notice) }))
vi.mock('@renderer/lib/modal/modal-surface', async original => ({
  ...await original<object>(), useConfirm: () => (asked: { onSuccess: () => void }) => asked.onSuccess(),
}))
vi.mock('@renderer/features/apps/panel/market-detail-dialog', async original => ({
  ...await original<object>(), useMarketDetailConfirmation: () => async () => true,
}))
// The computer keeps the skill and refuses to remove it; the market below is the function's replies.
const mine = { id: 'mine', name: 'skill-0', description: 'd', dir: '/s', enabled: true, source: { kind: 'market', id: 'o/r/skill-0', repo: 'o/r' } } as unknown as LibrarySkill
vi.mock('@renderer/features/library/library-host', async original => ({
  ...await original<object>(),
  libraryHostOf: () => ({ skillLibrary: { list: async () => [mine], remove: async () => { throw new Error('EPERM: the folder is in use') }, readSkill: async () => '' } }),
}))
vi.mock('@/mobile/market/marketDeviceHost', () => ({ marketDeviceHost: () => ({ key: 'computer-1' }) }))

const TOTAL = 200
const skill = (n: number) => ({ id: `o/r/skill-${n}`, source: 'o/r', skill: `skill-${n}`, name: `skill-${n}`, installs: 1000 - n, official: false })
let asked: string[]
/** Offsets answered `busy` from now on; and how many list requests the minute's budget still has. */
let busy: Set<number>
let budget: number
const computer = { device_id: 'computer-1', label: 'Office', hostname: 'office', is_online: true } as unknown as Device
let harness: ReturnType<typeof createReactHarness>

beforeEach(async () => {
  asked = []; busy = new Set(); budget = 12; said.length = 0
  queryClient.clear(); skillPlace.reset()
  const real = window.fetch.bind(window)
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), location.href)
    if (!url.pathname.endsWith('/skill-market')) return real(input, init)
    await new Promise(done => setTimeout(done, 80))
    if (url.searchParams.get('op') === 'skill') return Response.json({ ...skill(0), description: '', commit: 'c', dir: '', updatedAt: null, skillMd: '', audits: [], siblings: [] })
    const offset = Number(url.searchParams.get('offset')), limit = Number(url.searchParams.get('limit'))
    asked.push(`${offset}+${limit}`)
    if (budget-- <= 0 || busy.has(offset)) return Response.json({ error: 'busy' }, { status: 429 })
    return Response.json({ items: Array.from({ length: Math.max(0, Math.min(limit, TOTAL - offset)) }, (_, i) => skill(offset + i)), total: TOTAL, counts: {} })
  })
  await page.viewport(1000, 700)
  harness = createReactHarness()
  Object.assign(harness.container.style, { height: '700px', overflowY: 'auto' })
})
afterEach(async () => { await harness.cleanup(); vi.unstubAllGlobals() })

const surfaces = {
  desktop: { row: '[data-testid^="skill-card-"]', view: <SkillMarket onOpen={() => {}} onBack={() => {}} /> },
  phone: { row: '[data-testid^="phone-skill-o"]', view: <PhoneSkillMarket devices={[]} /> },
}
const rows = (selector: string) => document.querySelectorAll(selector).length
const toEnd = () => act(async () => { harness.container.scrollTop = harness.container.scrollHeight })
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 600)) })

it.each(['desktop', 'phone'] as const)('%s: each scroll to the end reads one more page, once, to the end of the list', async (name) => {
  const { row, view } = surfaces[name]
  await renderWithAppProviders(harness, view)
  await until('the first page is listed', () => rows(row) === 48)
  await settle()
  expect(asked).toEqual(['0+48'])
  for (const [shown, requests] of [[96, 2], [144, 3], [192, 4], [200, 5]] as const) {
    await toEnd()
    await until(`${shown} skills are listed`, () => rows(row) === shown)
    await settle()
    expect(asked).toHaveLength(requests)
  }
  await toEnd(); await settle()
  expect(asked).toEqual(['0+48', '48+48', '96+48', '144+48', '192+48'])
})

it.each(['desktop', 'phone'] as const)('%s: a page that is refused leaves the list, and is read again on retry', async (name) => {
  const { row, view } = surfaces[name]
  await renderWithAppProviders(harness, view)
  await until('the first page is listed', () => rows(row) === 48)
  busy.add(48)
  await toEnd()
  await until('the refusal is said', () => !!document.querySelector('[role="alert"]'))
  await settle()
  expect(rows(row)).toBe(48)
  const requests = asked.length
  await settle()
  expect(asked).toHaveLength(requests)
  busy.clear()
  await act(async () => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
  await until('the next page is listed', () => rows(row) === 96)
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it.each(['desktop', 'phone'] as const)('%s: a refresh that failed and then worked leaves the end of the list asking for more', async (name) => {
  const { row, view } = surfaces[name]
  await renderWithAppProviders(harness, view)
  await until('the first page is listed', () => rows(row) === 48)
  busy.add(0)
  await act(async () => { await queryClient.refetchQueries() })
  await until('the failure is said', () => !!document.querySelector('[role="alert"]'))
  await toEnd(); await settle()
  expect(asked.filter((one) => one !== '0+48')).toEqual([])
  busy.clear()
  await act(async () => document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click())
  await until('the failure is gone', () => !document.querySelector('[role="alert"]'))
  await toEnd()
  await until('the next page is listed', () => rows(row) === 96)
})

it.each([
  { width: 390, unread: false },
  { width: 390, unread: true },
  { width: 1000, unread: false },
  { width: 1000, unread: true },
])('reserves skill facts until the detail arrives at $width px (checks unread: $unread)', async ({ width, unread }) => {
  await page.viewport(width, 700)
  let response = Promise.withResolvers<Response>()
  const real = window.fetch.bind(window)
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes('skill-market?op=skill') ? response.promise : real(input, init))
  if (width === 390) {
    await renderWithAppProviders(harness, surfaces.phone.view)
    const open = () => document.querySelector<HTMLButtonElement>('[data-testid="phone-skill-o/r/skill-7"] .phone-market-row-main')
    await until('skill-7 is listed', () => !!open())
    await act(async () => open()!.click())
    await until('the phone skill sheet has settled', () => {
      const sheet = document.querySelector('[data-testid="phone-skill-product"][data-sheet-mobile="true"]')
      return !!sheet && !sheet.hasAttribute('data-starting-style') && sheet.getAnimations().every(animation => animation.playState === 'finished')
    })
  } else {
    await renderWithAppProviders(harness, <SkillPage id="o/r/skill-7" hostKey="local" onBack={() => {}} />)
  }
  const placeholder = '[data-testid="skill-page"] [data-unknown][aria-busy=true]'
  await until('the shared placeholder occupies the unread body', () => rows(placeholder) > 0)
  expect(document.body.textContent).not.toContain('Reading the skill')
  expect(rows('[data-testid="skill-action"]')).toBe(0)
  const header = document.querySelector('[data-testid="skill-page"] header')!
  expect(header.querySelectorAll('.mk-facts [data-unknown]')).toHaveLength(3)
  const message = translateSessionMessage('skillMarket.checksUnread')
  const pageBody = document.querySelector<HTMLElement>('[data-testid="skill-page"]')!
  expect(pageBody.innerText).not.toContain(message)
  const positions = () => ['.mk-acts', '.mk-dbody', '.mk-dbody > :first-child'].map(selector =>
    document.querySelector(`[data-testid="skill-page"] ${selector}`)!.getBoundingClientRect().top)
  const pending = positions()
  expect(header.textContent).toContain('skill-7')
  expect(header.textContent).toContain('o/r')
  expect([...header.querySelectorAll('button[title]')].map(link => link.getAttribute('title'))).toEqual(['https://github.com/o/r', 'https://skills.sh/o/r/skill-7'])
  const detail = (unavailable: boolean) => Response.json({
    ...skill(7), description: 'Resolved body', commit: 'c', dir: '', updatedAt: null, skillMd: '', audits: unavailable ? null : [], siblings: [],
  })
  response.resolve(detail(unread))
  await until('the same skill opens', () => !!document.body.textContent?.includes('Resolved body'))
  expect(rows(placeholder)).toBe(0)
  const checkPage = (unavailable: boolean) => {
    expect(positions()).toEqual(pending)
    expect(rows('[data-testid="skill-action"]')).toBe(1)
    const note = pageBody.querySelector<HTMLElement>('[data-testid="skill-checks-unread"]')
    if (unavailable) {
      expect(note!.closest('[role="status"]')).not.toBeNull()
      expect(pageBody.innerText.split(message)).toHaveLength(2)
      const bounds = note!.getBoundingClientRect()
      expect(bounds.top).toBeGreaterThanOrEqual(pageBody.querySelector('.mk-acts')!.getBoundingClientRect().bottom)
      expect(bounds.bottom).toBeLessThanOrEqual(pending[2]!)
      expect(note!.scrollWidth).toBeLessThanOrEqual(note!.clientWidth)
    } else {
      expect(note).toBeNull()
      expect(pageBody.innerText).not.toContain(message)
    }
  }
  checkPage(unread)
  response = Promise.withResolvers<Response>()
  const refreshing = marketSkillDetail.refresh('o/r/skill-7')
  checkPage(unread)
  response.resolve(detail(!unread))
  await refreshing
  await until('the checks refresh', () => pageBody.innerText.includes(message) !== unread)
  checkPage(!unread)
})

it('says so when the desktop page cannot uninstall a skill', async () => {
  await renderWithAppProviders(harness, <SkillPage id="o/r/skill-0" hostKey="local" onBack={() => {}} />)
  await until('the skill is installed', () => !!document.querySelector('[data-testid="skill-uninstall"]'))
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="skill-uninstall"]')!.click())
  await until('the failure is said', () => said.length > 0)
  expect(said).toEqual([expect.objectContaining({ tier: 'error', title: 'Uninstall failed', description: expect.stringContaining('EPERM') })])
  await until('it can be tried again', () => !document.querySelector<HTMLButtonElement>('[data-testid="skill-uninstall"]')!.disabled)
})

it('says so when the phone cannot remove a skill from a computer, and stays on the skill', async () => {
  await renderWithAppProviders(harness, <PhoneSkillInstalled device={computer} devices={[computer]} />)
  await until('the skill is listed', () => !!document.querySelector('[data-testid="phone-installed-skill-skill-0"]'))
  const row = document.querySelector<HTMLElement>('[data-testid="phone-installed-skill-skill-0"]')!
  await act(async () => (row.querySelector<HTMLElement>('button:not([role="switch"])') ?? row).click())
  await until('its page is open', () => !!document.querySelector('[data-testid="phone-skill-remove"]'))
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="phone-skill-remove"]')!.click())
  await until('the failure is said', () => said.length > 0)
  expect(said).toEqual([expect.objectContaining({ tier: 'error', title: 'Uninstall failed' })])
  expect(document.querySelector('[data-testid="phone-skill-remove"]')).not.toBeNull()
})
