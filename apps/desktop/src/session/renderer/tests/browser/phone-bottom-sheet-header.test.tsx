import { afterEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { IconButton } from '@/components/ui/IconButton'
import { ChevronLeft } from '@/lib/icons'
import { PhoneBottomSheetHeader } from '@/mobile/PhoneBottomSheetHeader'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => { harness?.cleanup(); harness = undefined; document.documentElement.style.removeProperty('--text-scale') })

const middle = (element: Element) => { const box = element.getBoundingClientRect(); return box.top + box.height / 2 }

// Every phone bottom sheet's title row: a title's first line is level with Close (and a leading Back) beside it,
// however many lines the title takes and at a larger system text size.
it.each([
  { title: '话题', leading: false, scale: '1' },
  { title: '话题', leading: true, scale: '1' },
  { title: '话题', leading: false, scale: '1.25' },
  { title: '允许「支付对账与财务月结核对」读取这个群的文件、成员和最近的消息记录', leading: false, scale: '1' },
])('the title "$title" (leading $leading, text $scale×) is level with Close', async ({ title, leading, scale }) => {
  await page.viewport(347, 754)
  setLocalePreference('zh-CN')
  document.documentElement.style.setProperty('--text-scale', scale)
  harness = createReactHarness()
  await renderWithAppProviders(harness, <LocalizationProvider><div style={{ width: 347 }}>
    <PhoneBottomSheetHeader title={title} onClose={() => {}}
      leading={leading ? <IconButton aria-label="返回" className="gg-phone-bottom-sheet-close"><ChevronLeft /></IconButton> : undefined} />
  </div></LocalizationProvider>)
  await until('the header', () => !!harness!.container.querySelector('.gg-phone-bottom-sheet-title-row > h2'))
  const heading = harness.container.querySelector<HTMLElement>('.gg-phone-bottom-sheet-title-row > h2')!
  const close = harness.container.querySelector('.gg-phone-bottom-sheet-title-row > .gg-phone-bottom-sheet-close:last-child')!
  // The first line box of the title, wherever the title wraps.
  const words = document.createRange()
  words.selectNodeContents(heading)
  const firstLine = words.getClientRects()[0]!
  expect(Math.abs(firstLine.top + firstLine.height / 2 - middle(close))).toBeLessThanOrEqual(1)
  if (leading) expect(Math.abs(middle(close) - middle(harness.container.querySelector('.gg-phone-bottom-sheet-title-row > :first-child')!))).toBeLessThanOrEqual(1)
  // One line keeps the row the keys' height: nothing below the keys grows.
  if (words.getClientRects().length === 1) expect(heading.parentElement!.getBoundingClientRect().height).toBe(close.getBoundingClientRect().height)
})
