/** @@@read-failed-phone: what is said when a reading failed grows with how much is missing, and the retry keeps its size. */
import { act } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { MessageLoadFailure } from '@/components/chat/MessageLoadFailure'
import { ReadFailed } from '@/components/ui/ReadFailed'
import '@/i18n/registerMessagingCatalog'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'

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
  expect(one('[data-read-failed="page"]').textContent).toBe('无法加载聊天记录网络连接失败，请检查网络后重试重试')
  expect(one('[data-read-failed="stale"]').textContent).toBe('不是最新内容')
  await userEvent.click(button('stale'))
  await until('the read goes again', () => tries === 1)
})

it('on a computer it is one line', async () => {
  await open(1200)
  expect(one('[data-read-failed]').textContent).toBe('无法加载聊天记录重试')
  expect(harness.container.querySelector('.gg-read-failed')).toBeNull()
})
