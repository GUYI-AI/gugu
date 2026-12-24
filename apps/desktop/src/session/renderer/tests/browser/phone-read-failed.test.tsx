/** @@@read-failed-phone: what is said when a reading failed grows with how much is missing, and the retry keeps its size. */
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { MessageLoadFailure } from '@/components/chat/MessageLoadFailure'
import { ReadFailed } from '@/components/ui/ReadFailed'
import { PhonePartnersPage } from '@/mobile/partners/PhonePartnersPage'
import { UsageCredits } from '@/components/usage/UsageCredits'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerContactsCatalog'
import '@/i18n/registerSettingsCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'

const ledger = vi.hoisted(() => ({ reads: 0 }))
vi.mock('@/lib/usage/cloud', async (original) => ({
  ...(await original<object>()),
  fetchLedgerPage: async () => { ledger.reads += 1; throw new TypeError('Failed to fetch') },
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

const retried: string[] = []
let answer: () => void = () => {}
const retry = (which: string) => () => { retried.push(which); return new Promise<void>((resolve) => { answer = resolve }) }
const one = <T extends Element = HTMLElement>(selector: string) => harness.container.querySelector<T>(selector)!
const button = (kind: string) => one<HTMLButtonElement>(`[data-read-failed="${kind}"] button`)

async function open(width: number) {
  retried.length = 0
  await page.viewport(width, 780)
  setLocalePreference('zh-CN')
  harness.container.style.cssText = `width:${width}px;display:flex;flex-direction:column;background:var(--bg)`
  await renderWithAppProviders(harness, (
    <LocalizationProvider>
      <ReadFailed kind="page" message="无法加载聊天记录" reason="网络连接失败，请检查网络" onRetry={retry('page')} />
      <ReadFailed kind="block" message="群聊加载失败" onRetry={retry('block')} />
      <ReadFailed kind="item" message="无法读取身份信息" onRetry={retry('item')} />
      <ReadFailed kind="stale" message="不是最新内容" onRetry={retry('stale')} />
    </LocalizationProvider>
  ))
}

it('on a phone each size says as much as is missing, and a tap shows the loading animation in a button of the same size', async () => {
  await open(390)
  expect(one('[data-read-failed="page"]').textContent).toContain('网络连接失败，请检查网络')
  expect(button('page').textContent).toBe('重试')
  expect(one('[data-read-failed="item"]').textContent).toBe('')
  expect(button('item').getAttribute('aria-label')).toBe('无法读取身份信息 重试')
  expect(one('[data-read-failed="block"]').textContent).toBe('群聊加载失败')
  for (const [kind, side] of [['block', 40], ['item', 32], ['stale', 32]] as const) {
    const { width, height } = button(kind).getBoundingClientRect()
    expect([kind, width, height]).toEqual([kind, side, side])
  }
  expect(button('page').getBoundingClientRect().height).toBe(40)
  // The hit area is 44: a point 5px outside the 32px circle still lands on it.
  const round = button('item').getBoundingClientRect()
  expect(document.elementFromPoint(round.left - 5, round.top + 16)?.closest('button')).toBe(button('item'))

  const before = button('page').getBoundingClientRect()
  await userEvent.click(button('page'))
  await until('the animation shows', () => button('page').getAttribute('aria-busy') === 'true' && button('page').textContent === '')
  expect(button('page').getBoundingClientRect().width).toBe(before.width)
  expect(button('page').getBoundingClientRect().height).toBe(before.height)
  await userEvent.click(button('page'))
  expect(retried).toEqual(['page'])
  await act(async () => { answer() })
  await until('the word is back', () => button('page').textContent === '重试')
})

it('beside its button a sentence does not ask to retry again, and keeps even lines', async () => {
  await page.viewport(320, 780)
  setLocalePreference('zh-CN')
  await renderWithAppProviders(harness, (
    <LocalizationProvider>
      <ReadFailed kind="page" message="无法加载设备，请检查网络。" onRetry={() => {}} />
      <ReadFailed kind="block" message="无法读取用量记录：网络连接失败，请检查网络后重试" onRetry={() => {}} />
      <ReadFailed kind="item" message="网络连接失败，请检查网络后重试" />
    </LocalizationProvider>
  ))
  expect(one('[data-read-failed="page"] p').textContent).toBe('无法加载设备，请检查网络')
  expect(one('[data-read-failed="block"]').textContent).toBe('无法读取用量记录：网络连接失败，请检查网络')
  // No button to ask with: the sentence keeps its request.
  expect(one('[data-read-failed="item"]').textContent).toBe('网络连接失败，请检查网络后重试')
  expect(getComputedStyle(one('[data-read-failed="page"] p')).getPropertyValue('text-wrap-style')).toBe('balance')
})

it('a conversation that cannot be read says why when the network is the reason, and only that it is old when rows are shown', async () => {
  await page.viewport(390, 780)
  setLocalePreference('zh-CN')
  let tries = 0
  const again = async () => { tries += 1 }
  await renderWithAppProviders(harness, (
    <LocalizationProvider>
      <MessageLoadFailure error={new TypeError('Failed to fetch')} inline={false} onRetry={again} />
      <MessageLoadFailure error={new Error('column messages_view.x does not exist')} inline onRetry={again} />
    </LocalizationProvider>
  ))
  expect(one('[data-read-failed="page"]').textContent).toBe('无法加载聊天记录网络连接失败，请检查网络重试')
  expect(one('[data-read-failed="stale"]').textContent).toBe('不是最新内容')
  await userEvent.click(button('stale'))
  await until('the read goes again', () => tries === 1)
})

// A list missing from the Partners page is named under its ↻, which stands in the middle of the page.
for (const [which, contacts, sentence] of [
  ['contacts', { contactsStatus: 'error' }, '联系人加载失败'],
  ['groups', { groupChatsStatus: 'error' }, '群聊加载失败'],
] as const) {
  it(`on the Partners page unread ${which} are named under a ↻ in the middle`, async () => {
    await page.viewport(390, 780)
    setLocalePreference('zh-CN')
    harness.container.style.cssText = 'position:fixed;inset:0;display:flex'
    const user = { id: 'user-1', email: 'user@example.test', nickname: 'User', gugu_number: 100000 }
    await renderWithAppProviders(harness, (
      <LocalizationProvider><PhonePartnersPage user={user} active onPushedChange={() => {}} /></LocalizationProvider>
    ), { auth: user, contacts })
    const status = `[data-testid="phone-partners-${which}-status"]`
    await until('the failure shows', () => !!harness.container.querySelector(`${status} button`))
    expect(one(status).textContent).toBe(sentence)
    const round = one(`${status} button`).getBoundingClientRect()
    const whole = one('[data-testid="phone-partners"]').getBoundingClientRect()
    expect(Math.abs((round.left + round.right) / 2 - (whole.left + whole.right) / 2)).toBeLessThanOrEqual(1)
  })
}

it('on the Usage page records that cannot be read are said once, and one tap reads the chart and the list', async () => {
  await page.viewport(390, 780)
  setLocalePreference('zh-CN')
  ledger.reads = 0
  let charts = 0
  await renderWithAppProviders(harness, (
    <LocalizationProvider>
      <UsageCredits range={{ from: '2026-11-01', to: '2026-12-01', days: 30 }}
        credits={{ status: 'error', error: '网络连接失败', retry: () => { charts += 1 } }} />
    </LocalizationProvider>
  ), { auth: { id: 'user-1', email: 'user@example.test', nickname: 'User' } })
  await until('the list was asked for and gave up', () => ledger.reads > 0 && !harness.container.querySelector('.na-skel-row'))
  expect(harness.container.querySelectorAll('[data-read-failed]').length).toBe(1)
  const before = ledger.reads
  await userEvent.click(button('block'))
  await until('both are read again', () => charts === 1 && ledger.reads > before)
})

it('on a computer it is one line', async () => {
  await open(1200)
  expect(one('[data-read-failed]').textContent).toBe('无法加载聊天记录重试')
  expect(harness.container.querySelector('.gg-read-failed')).toBeNull()
})
