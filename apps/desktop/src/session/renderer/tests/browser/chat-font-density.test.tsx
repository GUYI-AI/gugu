import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { textFilePatch } from '@gugu/session-core/lib'
import { createChatState, type ChatView } from '@gugu/session-chat-ui'
import type { ChatFontSize } from '../../../../../shared/device-preferences'
import { createSessionChatContext } from '@renderer/lib/chat/shared-chat-context'
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { scaledTextPx } from '@/mobile/textScale'
import { i18n, setLocalePreference } from '@/i18n'
import { writeDevicePreferences } from '@/lib/devicePreferences'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'
import '@renderer/index.css'
import '@/mobile/phone-look.css'
import '@/mobile/phone-shell.css'

vi.mock('@gugu/core/cloud/config', async original => ({ ...(await original<object>()), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
const cleanups: (() => void)[] = []
const fixed = new Date('2026-12-10T10:10:00Z').getTime()
const text = '改好了，改了这几处：\n\n- `login.css`：底部操作区加上 `padding-bottom: env(safe-area-inset-bottom)`\n- `Button.tsx`：全宽按钮最小高度改成 44，手指好点\n- 补了一条 390 宽的测试，确认按钮完整露出来\n\n测试 12 条全过。iPhone 和安卓模拟器上各看了一遍，按钮都完整可点。'
const phase = import.meta.env.VITE_FONT_CAPTURE_PHASE
beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(fixed + 180000)
  setLocalePreference('zh-CN')
  await i18n.changeLanguage('zh-CN')
  document.documentElement.dataset.theme = 'light'
  document.documentElement.style.setProperty('--text-scale', '1')
  document.documentElement.style.setProperty('--title-scale', '1')
  writeDevicePreferences({ chatFontSize: 'standard', messageDensity: 'standard' })
})
afterEach(() => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup())
  writeDevicePreferences({ chatFontSize: 'standard', messageDensity: 'standard' })
  delete window.__guguFontScale
  vi.restoreAllMocks()
})

async function conversation(phone: boolean, size: ChatFontSize, density: 'compact' | 'standard' | 'loose', system: number | null = 1) {
  vi.spyOn(Date, 'now').mockReturnValue(fixed + 180000)
  await page.viewport(phone ? 390 : 800, 1800)
  if (phone && system !== null) window.__guguFontScale = system
  else delete window.__guguFontScale
  document.documentElement.style.setProperty('--text-scale', String(scaledTextPx(16) / 16))
  document.documentElement.style.setProperty('--title-scale', String(scaledTextPx(24) / 24))
  writeDevicePreferences({ chatFontSize: size, messageDensity: density })
  const harness = createReactHarness()
  harness.container.style.cssText = `position:fixed;inset:0;width:${phone ? 390 : 800}px;height:1800px;background:var(--bg);color:var(--fg);display:flex`
  if (phone) { harness.container.setAttribute('data-phone-shell', ''); harness.container.setAttribute('data-ta-scope', '') }
  const context = createSessionChatContext(phone)
  const state = createChatState(context)
  const files = ['login.css', 'Button.tsx'].map((path, i) => ({ kind: 'patch-tool-call' as const, id: `diff-${i}`, seq: i + 1, toolCallId: `diff-${i}`, title: 'Edit', status: 'done' as const,
    contentBlocks: [textFilePatch(path, 'before', 'after')] }))
  state.transcript.history.seed([
    { id: 't1', seq: 1, initiator: 'user', startedAt: fixed, endedAt: fixed + 95000, outcome: { kind: 'done' }, items: [
      { kind: 'message', id: 'u1', seq: 0, role: 'user', text: '登录页在手机上底部按钮被挡住了，帮我看看为什么，顺手修一下。', at: fixed },
      ...files,
      ...Array.from({ length: 5 }, (_, i) => ({ kind: 'mcp-tool-call' as const, id: `step-${i}`, seq: i + 3, toolCallId: `step-${i}`, title: 'Read', server: 'fixture', tool: 'read', status: 'done' as const })),
      { kind: 'message', id: 'a1', seq: 10, role: 'assistant', text, at: fixed + 95000 },
    ] },
    { id: 't2', seq: 2, initiator: 'user', startedAt: fixed + 100000, endedAt: fixed + 140000, outcome: { kind: 'done' }, items: [
      { kind: 'message', id: 'u2', seq: 0, role: 'user', text: '桌面宽度也检查一下有没有被影响。', at: fixed + 100000 },
      { kind: 'mcp-tool-call', id: 'step-desktop', seq: 1, toolCallId: 'step-desktop', title: 'Read', server: 'fixture', tool: 'read', status: 'done' },
      { kind: 'message', id: 'a2', seq: 2, role: 'assistant', text: '桌面宽度没受影响，1280 宽截图和改之前一致。', at: fixed + 140000 },
    ] },
  ])
  let view: ChatView | undefined
  cleanups.push(() => { harness.cleanup(); state.dispose(); context.dispose() })
  await harness.render(<SessionUiTheme theme="light"><AgentConversationView layout={{ preset: 'double', userGutter: 0, phone }} context={context} state={state} commands={{ conversationAgentName: () => 'Codex 3', conversationClock: () => fixed + 180000 }} onReady={ready => { view = ready }} /></SessionUiTheme>)
  await until('four real transcript bubbles plus edited files rendered', () => !!view && harness.container.querySelectorAll('[data-user-card]').length === 4 && !!harness.container.querySelector('[data-slot="file-change-summary"]'))
  await document.fonts.ready
  await act(async () => { view!.scrollToItem('u1', { align: 'start' }) })
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  for (const bubble of harness.container.querySelectorAll<HTMLElement>('[data-user-card]')) {
    expect(bubble.querySelector('.gg-md')?.textContent?.trim()).toBeTruthy()
    expect(textContrast(bubble, harness.container)).toBeGreaterThanOrEqual(4.5)
  }
  return { harness, context, state, view: view! }
}

function textContrast(bubble: HTMLElement, surface: HTMLElement): number {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  const luminance = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).reduce((sum, value, i) => {
    const c = value / 255
    return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
  }, 0)
  ctx.fillStyle = getComputedStyle(surface).backgroundColor; ctx.fillRect(0, 0, 1, 1)
  ctx.fillStyle = getComputedStyle(bubble).backgroundColor; ctx.fillRect(0, 0, 1, 1)
  const background = luminance()
  ctx.fillStyle = getComputedStyle(bubble.querySelector('.gg-md')!).color; ctx.fillRect(0, 0, 1, 1)
  const foreground = luminance()
  return (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05)
}

it.each([false, true])('captures true product renderer variants phone=%s', async phone => {
  const sizes = phase === 'baseline' ? ['standard'] as const : ['small', 'standard', 'largest'] as const
  const densities = phase === 'baseline' ? ['standard'] as const : ['compact', 'standard', 'loose'] as const
  for (const size of sizes) for (const density of densities) {
    const { harness, context } = await conversation(phone, size, density)
    const body = harness.container.querySelector<HTMLElement>('[data-user-card] .gg-md')!
    const expected = phone ? { small: 13, standard: 15, largest: 23 }[size] : { small: 14, standard: 16, largest: 24 }[size]
    if (phase !== 'baseline') expect(parseFloat(getComputedStyle(body).fontSize)).toBe(expected)
    expect(context.config.roles.body.size).toBe(phase === 'baseline' ? 16 : expected)
    const label = `${phone ? 'phone' : 'desktop'}-${size}-${density}`
    if (phase) await page.screenshot({ element: harness.container, path: `__screenshots__/font-density/${phase}/${label}.png` })
    const bubbles = [...harness.container.querySelectorAll<HTMLElement>('[data-user-card]')]
    expect(bubbles.every(el => el.scrollHeight <= el.clientHeight + 1), label).toBe(true)
    cleanups.splice(0).reverse().forEach(cleanup => cleanup())
  }
})

it.each([
  ['small', 13], ['standard', 15], ['large', 17], ['larger', 19], ['largest', 23],
] as const)('renders and measures the phone agent transcript at the %s setting', async (size, px) => {
  const { harness, context } = await conversation(true, size, 'standard', null)
  expect(context.config.roles.body.size).toBe(px)
  expect(getComputedStyle(harness.container.querySelector('[data-user-card] .gg-md')!).fontSize).toBe(`${px}px`)
})

it('updates mounted typography, measurement and message spacing without remounting', async () => {
  const { harness, context } = await conversation(false, 'standard', 'standard')
  const body = harness.container.querySelector<HTMLElement>('[data-user-card] .gg-md')!
  const card = body.closest<HTMLElement>('[data-user-card]')!
  const before = getComputedStyle(card).paddingTop
  const oldEpoch = context.measureEpoch()
  await act(async () => writeDevicePreferences({ chatFontSize: 'largest', messageDensity: 'loose' }))
  expect(context.config.roles.body.size).toBe(24)
  await until('the live product view updates', () => getComputedStyle(body).fontSize === '24px' && getComputedStyle(card).paddingTop !== before)
  expect(context.measureEpoch()).toBeGreaterThan(oldEpoch)
  expect(getComputedStyle(card).paddingTop).toBe('16px')
  expect(parseFloat(getComputedStyle(harness.container.querySelector('[data-slot="day-separator-label"]')!).fontSize)).toBe(18)
  expect(parseFloat(getComputedStyle(harness.container.querySelector('[data-slot="file-change-summary"] button span')!).fontSize)).toBe(21)
})

it('preserves Standard on a phone with 150% system text', async () => {
  const { harness, context } = await conversation(true, 'standard', 'standard', 1.5)
  expect(context.config.roles.body.size).toBe(22.5)
  expect(context.config.roles.body.lineHeight).toBe(36)
  expect(context.config.roles.h1.size).toBe(30)
  if (phase) await page.screenshot({ element: harness.container, path: `__screenshots__/font-density/${phase}/phone-standard-standard-system150.png` })
})

it('caps actual phone body and heading roles and keeps them fully measured', async () => {
  const { harness, context, state } = await conversation(true, 'largest', 'standard', 1.5)
  await act(async () => state.transcript.history.seed([{ id: 'heading-turn', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'heading', seq: 0, role: 'assistant', text: '# 一级标题\n\n## 二级标题\n\n正文仍然是正文，不因为选择特大就变成标题。' },
  ] }]))
  await until('the genuine markdown headings mount', () => !!harness.container.querySelector('.gg-md h2'))
  expect(context.config.roles.body.size).toBe(30)
  const body = harness.container.querySelector<HTMLElement>('[data-user-card] .gg-md')!
  expect(getComputedStyle(body).fontSize).toBe('30px')
  expect(getComputedStyle(body.querySelector('h1')!).fontSize).toBe('30px')
  expect(getComputedStyle(body.querySelector('h2')!).fontSize).toBe('25px')
  const card = body.closest<HTMLElement>('[data-user-card]')!
  expect(body.getBoundingClientRect().bottom).toBeLessThanOrEqual(card.getBoundingClientRect().bottom)
  expect(card.scrollHeight).toBeLessThanOrEqual(card.clientHeight + 1)
  await act(async () => writeDevicePreferences({ chatFontSize: 'standard' }))
  await until('Standard restores the compact Markdown title rule', () => getComputedStyle(body).fontSize === '22.5px' && getComputedStyle(body.querySelector('h1')!).fontSize === '33.75px')
  // Standard compact titles still use the existing em ratios relative to the phone body.
  expect(getComputedStyle(body.querySelector('h2')!).fontSize).toBe('28.125px')
})
