/**
 * owner 10-28 手机试用:底部菜单没选中的那格看不清,图标和字没上下居中,切换时一点动静都没有。
 * 真 Chromium、真 tokens / 咕咕页渐变 / 手机壳样式,挂产品同一个 PhoneTabBar,347 宽。
 */
import { createRef, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, expect, it } from 'vitest'
import { cdp, page, userEvent } from 'vitest/browser'
import { LocalizationProvider, getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { PhoneSearchButton } from '@/mobile/PhoneSearchButton'
import { MobileTabPager } from '@/mobile/MobileTabPager'
import { PhoneTabBar } from '@/mobile/PhoneTabBar'
import { commandRegistry } from '@renderer/lib/commands/registry'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/session/renderer/features/apps/app-conversation.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

let root: Root | null = null
// Releasing a press on search opens the global search panel; the shell mounts its host, this page stands one in.
const releasePanelHost = commandRegistry.register({ scopeId: 'app', getCommands: () => [{ id: 'app.searchPanel', hideFromPalette: true, execute: () => {} }] })
afterAll(releasePanelHost)
const previousLocale = getLocaleSnapshot().preference
afterEach(() => {
  setLocalePreference(previousLocale)
  root?.unmount()
  root = null
  document.documentElement.removeAttribute('data-theme')
  document.body.replaceChildren()
})

const VIEWPORT = { viewportHeight: 844, viewportOffsetTop: 0, inputFocused: false, keyboardVisible: null }
const TABS = ['chats', 'contacts', 'settings'] as const

async function mountBar(theme: 'dark' | 'light', activeTab: (typeof TABS)[number] = 'chats', { width = 347, height = 844, requests = 0 } = {}) {
  await page.viewport(width, height)
  setLocalePreference('zh-CN')
  if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light')
  const shell = document.body.appendChild(document.createElement('div'))
  shell.setAttribute('data-phone-shell', '')
  shell.setAttribute('data-ta-scope', '')
  shell.style.cssText = 'position:fixed;inset:0;background:var(--ta-app-bg)'
  root = createRoot(shell)
  const barRef = createRef<HTMLElement>()
  const render = (tab: (typeof TABS)[number]): void => root!.render(
    <LocalizationProvider>
      <PhoneSearchButton />
      <PhoneTabBar activeTab={tab} onTabChange={(next) => render(next as (typeof TABS)[number])} pendingContactsCount={requests} barRef={barRef} tabs={TABS} viewport={{ ...VIEWPORT, viewportHeight: height }} />
    </LocalizationProvider>,
  )
  render(activeTab)
  await until('the tab bar has mounted', () => document.querySelectorAll('.gg-phone-nav-item').length === TABS.length)
  return { shell, render, barRef, items: [...document.querySelectorAll<HTMLElement>('.gg-phone-nav-item')] }
}

function rgb(css: string): number[] {
  const srgb = css.match(/color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/)
  if (srgb) return [Number(srgb[1]), Number(srgb[2]), Number(srgb[3])]
  // 从种子色 color-mix(in oklab, …) 出来的值,Chromium 原样报 oklab(L a b / α)。
  const ok = css.match(/oklab\(([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/)
  if (ok) {
    const [L, A, B] = [Number(ok[1]), Number(ok[2]), Number(ok[3])]
    const [l, mm, s] = [L + 0.3963377774 * A + 0.2158037573 * B, L - 0.1055613458 * A - 0.0638541728 * B, L - 0.0894841775 * A - 1.291485548 * B].map((v) => v ** 3)
    return [
      4.0767416621 * l! - 3.3077115913 * mm! + 0.2309699292 * s!,
      -1.2684380046 * l! + 2.6097574011 * mm! - 0.3413193965 * s!,
      -0.0041960863 * l! - 0.7034186147 * mm! + 1.707614701 * s!,
    ].map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))
  }
  const m = css.match(/rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)/)
  if (!m) throw new Error(`unparsed color: ${css}`)
  return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255]
}
const luminance = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** 玻璃底在页底渐变上的实际颜色:把栏的半透明白按 alpha 叠到渐变末端色上(玻璃模糊的就是那一段)。 */
function glassOver(bar: HTMLElement, pageBottom: readonly number[]): number[] {
  const css = getComputedStyle(bar).backgroundColor
  const alpha = Number(css.match(/[\d.]+(?=\))/)?.[0] ?? 1)
  const glass = rgb(css)
  return glass.map((g, i) => g * alpha + pageBottom[i]! * (1 - alpha))
}

it.each([
  ['dark', [0x1b / 255, 0x19 / 255, 0x16 / 255]],
  ['light', [0xec / 255, 0xeb / 255, 0xe8 / 255]],
] as const)('%s: the unselected tab reads at 4.5:1 or better on the glass', async (theme, pageBottom) => {
  const { items } = await mountBar(theme)
  const bar = document.querySelector<HTMLElement>('.gg-phone-nav-destinations')!
  const idle = rgb(getComputedStyle(items[1]!).color)
  expect(contrast(idle, glassOver(bar, pageBottom))).toBeGreaterThanOrEqual(4.5)
})

// owner 10-28 真机:浅色米色底上,选中「伙伴」那颗胶囊淡得看不出来。
it.each([
  ['dark', [0x1b / 255, 0x19 / 255, 0x16 / 255]],
  ['light', [0xec / 255, 0xeb / 255, 0xe8 / 255]],
] as const)('%s: the selected capsule stands apart from the glass', async (theme, pageBottom) => {
  await mountBar(theme, 'contacts')
  const bar = document.querySelector<HTMLElement>('.gg-phone-nav-destinations')!
  const glass = glassOver(bar, pageBottom)
  const pillCss = getComputedStyle(bar, '::before').backgroundColor
  const alpha = Number(pillCss.match(/\/ ([\d.]+)\)|rgba\([^)]*,\s*([\d.]+)\)/)?.slice(1).find(Boolean) ?? 1)
  const pill = rgb(pillCss).map((c, i) => c * alpha + glass[i]! * (1 - alpha))
  expect(contrast(pill, glass)).toBeGreaterThanOrEqual(1.15)
  await page.screenshot({ path: `phone-tabbar-${theme}-partners.png` })
})

it('centers the icon and label inside each tab, where the selection pill sits', async () => {
  const { items } = await mountBar('dark')
  for (const item of items) {
    const box = item.getBoundingClientRect()
    const icon = item.querySelector<HTMLElement>('.gg-phone-nav-icon')!.getBoundingClientRect()
    const label = item.querySelector<HTMLElement>(':scope > span:last-child')!
    // The phone-wide gap remap must not replace the tab's own gap, and nothing may nudge the label back into place.
    expect(getComputedStyle(item).rowGap).toBe('2px')
    expect(getComputedStyle(label).transform).toBe('none')
    expect(label.getBoundingClientRect().height).toBe(14)
    expect(getComputedStyle(label).lineHeight).toBe('14px')
    expect(getComputedStyle(label).flexShrink).toBe('0')
    const above = icon.top - box.top
    const below = box.bottom - label.getBoundingClientRect().bottom
    expect(above, 'the icon stays inside the pill').toBeGreaterThan(0)
    expect(Math.abs(above - below), `top ${above} / bottom ${below}`).toBeLessThanOrEqual(1)
  }
  await page.screenshot({ path: 'phone-tabbar-chats.png' })
})

// owner 11-22: a tap switches at once, ❌ a capsule that flows like water (the liquid motion of #3310 was deleted then and
// came back in #5775, owner 12-18: the capsule stretched into one long bar across two tabs). In the frame the tap lands,
// the capsule already sits on the target at one tab's size and both colours are in place; nothing on the bar animates.
it('tapping a tab moves the capsule at its own size and switches colours at once, with nothing animating', async () => {
  const { items } = await mountBar('dark')
  const nav = document.querySelector<HTMLElement>('.gg-phone-nav-destinations')!
  expect(nav.getBoundingClientRect().width).toBe(307)
  expect(nav.getBoundingClientRect().height).toBe(52)
  const pill = () => {
    const style = getComputedStyle(nav, '::before')
    return { left: new DOMMatrixReadOnly(style.transform).m41 + Number.parseFloat(style.insetInlineStart), width: Number.parseFloat(style.width) }
  }
  const settledColor = getComputedStyle(items[0]!).color
  for (const [to, from] of [[1, 0], [2, 1], [0, 2]] as const) {
    items[to]!.click()
    await until('the tapped tab is current', () => items[to]!.getAttribute('aria-current') === 'page')
    expect(document.getAnimations().filter((a) => nav.closest('nav')!.contains((a.effect as KeyframeEffect | null)?.target ?? null)).map((a) => `${(a as CSSTransition).transitionProperty} on ${((a.effect as KeyframeEffect).target as Element).className}`), 'nothing animates on the bar').toEqual([])
    const cell = items[to]!.getBoundingClientRect()
    expect(pill().left).toBeCloseTo(cell.left - nav.getBoundingClientRect().left, 0)
    expect(pill().width).toBeCloseTo(cell.width, 0)
    expect(getComputedStyle(items[to]!).color).toBe(settledColor)
    expect(getComputedStyle(items[from]!).color).not.toBe(settledColor)
  }
})

// #3310 真界面对照:安卓 WebView 点完一格,:hover 粘在那一格上,ghost 按钮的悬停底(4% 白)铺在目标格,
// 选中那格比平时亮一档。触屏(hover: none)上底栏格子不留悬停底;有鼠标的照旧。
it('a tab left hovered by a finger tap paints no surface of its own, only on touch screens', async () => {
  const { items } = await mountBar('dark')
  // 底色有 150ms 的颜色过渡:先跑完再读,读透明度不读字符串(过渡中途是 oklab(0 0 0 / 0) 这类写法)
  const surfaceAlpha = (el: HTMLElement) => {
    el.getAnimations().forEach((animation) => animation.finish())
    const color = getComputedStyle(el).backgroundColor
    const slash = color.match(/\/\s*([\d.]+)(%?)\s*\)$/)
    if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1)
    const rgba = color.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/)
    return rgba ? Number(rgba[1]) : color === 'transparent' ? 0 : 1
  }
  await userEvent.hover(items[1]!)
  expect(items[1]!.matches(':hover')).toBe(true)
  expect(surfaceAlpha(items[1]!), 'a mouse still gets its hover surface').toBeGreaterThan(0)
  // Not via CDP touch emulation: switching it off makes Chromium re-detect the real input devices, and a Linux CI
  // runner has no mouse, so every later test file in this tab would be left on a hover-less screen. Instead the
  // touch-only rule is lifted out of its media query and applied directly.
  const rulesOf = (list: CSSRuleList): CSSRule[] => [...list].flatMap((rule) => ('cssRules' in rule ? [rule, ...rulesOf((rule as CSSGroupingRule).cssRules)] : [rule]))
  const sheetRules = [...document.styleSheets].flatMap((sheet) => { try { return rulesOf(sheet.cssRules) } catch { return [] } })
  const touchOnly = sheetRules
    .filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText === '(hover: none)')
    .flatMap((rule) => [...rule.cssRules])
    .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && items[1]!.matches(rule.selectorText))
  expect(touchOnly.length, 'a touch-only rule targets the hovered tab').toBeGreaterThan(0)
  const lifted = document.head.appendChild(document.createElement('style'))
  try {
    lifted.textContent = touchOnly.map((rule) => rule.cssText).join('\n')
    expect(surfaceAlpha(items[1]!), 'a finger-hovered tab paints nothing').toBe(0)
  } finally {
    lifted.remove()
  }
})

it.each(['light', 'dark'] as const)('%s: pressing search preserves the glyph as well as the glass surface', async (theme) => {
  const { barRef } = await mountBar(theme)
  const button = document.querySelector<HTMLButtonElement>('[data-testid="phone-list-search"]')!
  const glyph = button.querySelector('svg')!
  const reading = () => ({
    glyphOpacity: getComputedStyle(glyph).opacity,
    buttonOpacity: getComputedStyle(button).opacity,
    background: getComputedStyle(button).backgroundColor,
    top: barRef.current!.getBoundingClientRect().top,
  })
  const before = reading()
  button.focus()
  // A held Space produces the same native :active state as a finger resting on
  // the control. An instantaneous click can skip the offending painted frame.
  await userEvent.keyboard('{Space>}')
  try {
    expect(button.matches(':active')).toBe(true)
    for (let frame = 0; frame < 3; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      expect(reading()).toEqual(before)
    }
  } finally {
    await userEvent.keyboard('{/Space}')
  }
  expect(reading()).toEqual(before)
})


it('the page goes out under the bar across the whole screen, and the fade takes no taps', async () => {
  await mountBar('light')
  const fade = getComputedStyle(document.querySelector('[data-phone-tabbar]')!, '::before')
  expect(Number.parseFloat(fade.width)).toBe(innerWidth)
  expect(fade.pointerEvents).toBe('none')
})

// Returning to the list, the page's transition group is drawn over everything unnamed, and the rows showed past the bar.
it('the fade has its own group while a page transition arrives at the bar', async () => {
  await mountBar('light')
  document.documentElement.dataset.mobileArrived = ''
  try {
    expect(getComputedStyle(document.querySelector('[data-phone-tabbar]')!, '::before').viewTransitionName).toBe('phone-tabbar-veil')
  } finally { delete document.documentElement.dataset.mobileArrived }
})

it('shows the pending request count on the Partners destination', async () => {
  const { items } = await mountBar('light', 'contacts', { width: 348, height: 694, requests: 4 })
  const badges = items.map((item) => item.querySelector('.gg-phone-nav-badge')?.textContent)
  expect(badges).toEqual([undefined, '4', undefined])
  const badge = items[1]!.querySelector('.gg-phone-nav-badge')!.getBoundingClientRect()
  // The icon's box ends 2px past its last stroke: the count stands beside the drawing, not on it.
  expect(badge.left).toBeGreaterThanOrEqual(items[1]!.querySelector('.gg-phone-nav-icon')!.getBoundingClientRect().right - 2)
  expect(innerWidth).toBe(348)
  expect(innerHeight).toBe(694)
  if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
    path: `__screenshots__/phone-2694-a/F02-tabbar-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
  })
})


it('settles a Chromium touch drag to the next root without crossing two tabs', async () => {
  const { shell } = await mountBar('light', 'chats', { width: 348, height: 694, requests: 4 })
  function PagerFixture() {
    const [tab, setTab] = useState<(typeof TABS)[number]>('chats')
    const barRef = useRef<HTMLElement>(null)
    const onSettle = (next: string) => setTab(next as (typeof TABS)[number])
    return <LocalizationProvider><div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <MobileTabPager mobile tabs={TABS} activeTab={tab} swipeable onSettle={onSettle} tabBarRef={barRef}
        pages={{ chats: <h1>消息</h1>, contacts: <h1>伙伴</h1>, settings: <h1>我的</h1> }} />
      <PhoneTabBar tabs={TABS} activeTab={tab} onTabChange={onSettle} barRef={barRef}
        pendingContactsCount={4} viewport={{ ...VIEWPORT, viewportHeight: 694 }} />
    </div></LocalizationProvider>
  }
  root!.render(<PagerFixture />)
  await until('the phone pager is mounted', () => !!shell.querySelector('[data-mobile-tab-pager]'))
  const frame = window.frameElement!.getBoundingClientRect()
  const session = cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> }
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: frame.left + x * frame.width / innerWidth, y: frame.top + 280 * frame.height / innerHeight }],
    })
  const selected = (tab: string) => shell.querySelector(`[data-mobile-tab-page="${tab}"]:not([inert])`)
  expect(selected('chats')).not.toBeNull()
  await touch('touchStart', 290)
  for (const x of [250, 210, 170, 130, 90, 50]) await touch('touchMove', x)
  await touch('touchEnd', 50)
  await until('the swipe settles in the middle cell', () => !!selected('contacts'))
  expect(selected('settings')).toBeNull()
  expect(innerWidth).toBe(348)
  expect(innerHeight).toBe(694)
  if (import.meta.env.VITE_PHONE_2694_A_CAPTURE) await page.screenshot({
    path: `__screenshots__/phone-2694-a/F65-pager-${innerWidth}x${innerHeight}.png`, animations: 'disabled',
  })
})
