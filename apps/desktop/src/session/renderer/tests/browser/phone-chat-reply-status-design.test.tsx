import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { ThemeProvider } from '@/store/theme'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { RunningTokenBar } from '@/components/agentStatus/RunningTokenBar'
import { memberNameHue } from '@/lib/people/memberNameHue'
import type { MemberProfileCardModel } from '@/components/MemberProfileCard'
import { getLocaleSnapshot, i18n, setLocalePreference } from '@/i18n'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerAgentsCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@renderer/index.css'
import '@gugu/session-shared/running-glyph.css'

vi.mock('@/platform', () => import('../../../../../../../tests/support/capacitorPlatformTestDouble'))
vi.mock('@gugu/core/cloud/config', async original => ({ ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'test-anon-key' }))
vi.mock('@/hooks/useAgentHarnessIdentity', () => ({ useAgentHarnessIdentity: () => 'codex' }))
const { MessageBubble } = await import('@/components/chat/MessageBubble')
const initialLocale = getLocaleSnapshot().preference
const initialTheme = readThemePreference()
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness?.cleanup(); document.documentElement.removeAttribute('data-phone-root'); setLocalePreference(initialLocale); writeThemePreference(initialTheme) })
const sender = { id: 'peer', displayName: 'Peer', avatar: null, type: 'human' } as MemberProfileCardModel
/** What the body's last line keeps free for the time: its lead-in and the time as this font draws it, never under the signed width. */
function timeRoom(root: HTMLElement, lead: number, signed: number) {
  const text = [...root.querySelector('[data-message-time]')!.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!
  const drawn = document.createRange()
  drawn.selectNodeContents(text)
  return Math.max(signed, lead + drawn.getBoundingClientRect().width)
}
const popup = () => document.querySelector<HTMLElement>('[data-chat-reply-preview-popup]')

for (const width of [347, 390]) for (const theme of ['light', 'dark'] as const) {
  it(`${width}/${theme}: the phone quote is a line at the top of the bubble that goes straight to the source`, async () => {
    await page.viewport(width, 844)
    setLocalePreference('zh-CN')
    writeThemePreference(theme)
    harness = createReactHarness()
    harness.container.className = `gugu-skin em${theme}`
    harness.container.setAttribute('data-phone-shell', '')
    document.documentElement.setAttribute('data-phone-root', '')
    harness.container.setAttribute('data-phone-chat-surface', '')
    harness.container.style.cssText = `position:fixed;left:0;top:100px;width:${width}px`
    const jump = vi.fn()
    const bubble = (id: string, reply: boolean) => <div id={id}><MessageBubble
      msg={message({ id, is_mine: false, sender_user_id: 'peer', content: 'This reply keeps the same source.', reply_to_message_id: reply ? 'source' : null, reply_to_sender_user_id: 'peer', reply_to_content: 'Original question' })}
      memberProfile={sender} memberProfiles={{ peer: sender }} compactMobile isGroup
      onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} onShowMessage={jump} /></div>
    await renderWithAppProviders(harness, <ThemeProvider>{bubble('plain', false)}{bubble('answer', true)}</ThemeProvider>)
    const root = harness.container.querySelector<HTMLElement>('#answer')!, plain = harness.container.querySelector<HTMLElement>('#plain')!
    const quote = root.querySelector<HTMLElement>('[data-testid="message-reply-quote"]')!
    const time = root.querySelector<HTMLElement>('[data-message-time]')!
    expect(quote.textContent).toBe('Peer：Original question')
    expect(time.querySelector('button, svg'), 'the time row is only the time').toBeNull()
    expect(root.querySelector('[data-message-sender-name] button:not(.msg-sender-link)')).toBeNull()
    expect(getComputedStyle(quote).color, 'the quote is written in the bubble\'s quiet ink').toBe(getComputedStyle(time).color)
    // The quote is read, the name and time are glanced at: one step above them (10/14), one below the words (owner's call).
    expect([getComputedStyle(quote).fontSize, getComputedStyle(quote).lineHeight], 'the quote reads at 12/18').toEqual(['12px', '18px'])
    expect([getComputedStyle(time).fontSize, getComputedStyle(time).lineHeight], 'above the time\'s 10/14').toEqual(['10px', '14px'])
    expect(quote.querySelector('.gg-one-line-quote-bar')!.getBoundingClientRect().width).toBe(2)
    const tail = (el: HTMLElement) => getComputedStyle(el.querySelector('.gg-md p:last-child')!, '::after')
    expect(tail(root).width, 'the time keeps the room it has in any bubble').toBe(tail(plain).width)
    expect(tail(root).paddingLeft).toBe(tail(plain).paddingLeft)
    const open = quote.querySelector<HTMLElement>('button')!
    expect(open.getAttribute('title')).toBeTruthy()
    await act(async () => { await userEvent.click(open) })
    expect(jump.mock.calls).toEqual([['source']])
    expect(popup()).toBeNull()
    await act(async () => { open.focus(); await userEvent.keyboard('{Enter}') })
    expect(jump.mock.calls).toEqual([['source'], ['source']])
    expect(popup()).toBeNull()
  })
}

it.each(['running', 'thinking'] as const)('draws the same %s mark on the phone dock as on desktop, and keeps the token action', async stateKey => {
  await page.viewport(390, 844)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  const clicked = vi.fn()
  const token = { id: 'agent', name: 'Agent', avatarUrl: null, avatarSeed: 'agent', stateKey, mine: true, toolCount: 0, lastActiveAt: null }
  const bar = <RunningTokenBar tokens={[token]} previewChatId={null} onTokenClick={clicked} />
  await renderWithAppProviders(harness, <><div data-old-running>{bar}</div><ChatBottomDock reserve={false} running above={bar}><div>Input</div></ChatBottomDock></>)
  const tokenButton = harness.container.querySelector<HTMLButtonElement>('.gg-phone-chat-dock .rtb-tok')!
  const glyph = (root: Element) => root.querySelector<HTMLElement>('.gg-running-glyph')!.getBoundingClientRect()
  expect(glyph(tokenButton).width).toBeCloseTo(glyph(harness.container.querySelector('[data-old-running]')!).width, 1)
  expect(glyph(tokenButton).left).toBeGreaterThan(tokenButton.querySelector('.rtb-nm')!.getBoundingClientRect().right)
  expect(tokenButton.getAttribute('aria-label')).toContain('Agent')
  expect(tokenButton.getAttribute('aria-label')).toContain(i18n.t(`runtime.stateWord.${stateKey}`, { ns: 'agents' }))
  await act(async () => { await userEvent.click(tokenButton) })
  expect(clicked).toHaveBeenCalledWith('agent')
})

it('keeps the existing phone running-token long press separate from its mention click', async () => {
  await page.viewport(390, 844)
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column'
  const clicked = vi.fn()
  await renderWithAppProviders(harness, <ChatBottomDock reserve={false} running above={<RunningTokenBar
    tokens={[{ id: 'agent', name: 'Agent', avatarUrl: null, avatarSeed: 'agent', stateKey: 'running', toolCount: 0, lastActiveAt: null }]}
    previewChatId="test-chat" onTokenClick={clicked} />}><div>Input</div></ChatBottomDock>)
  const button = harness.container.querySelector<HTMLElement>('.rtb-tok')!
  await act(async () => { button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 10, clientY: 10 })) })
  await until('existing running detail opens from long press', () => !!document.querySelector('[data-row-hover-card="running-agent"]'))
  expect(document.querySelector('[data-row-hover-card="running-agent"]')!.getAttribute('aria-label')).toBe('Agent')
  await act(async () => {
    button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }))
    const release = new Event('touchend', { bubbles: true, cancelable: true })
    button.dispatchEvent(release)
    expect(release.defaultPrevented).toBe(true)
  })
  expect(clicked).not.toHaveBeenCalled()
})

it('reserves the signed plain timestamp minimum but grows for a larger caption', async () => {
  await page.viewport(390, 844)
  setLocalePreference('zh-CN')
  harness = createReactHarness()
  harness.container.className = 'gugu-skin emlight'
  harness.container.setAttribute('data-phone-shell', '')
  document.documentElement.setAttribute('data-phone-root', '')
  harness.container.setAttribute('data-phone-chat-surface', '')
  await renderWithAppProviders(harness, <MessageBubble msg={message({ id: 'plain', content: 'Short.', created_at: '2026-12-10T19:02:00.000Z', is_mine: true })}
    compactMobile isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />)
  const end = harness.container.querySelector('.gg-md p:last-child')!
  expect(getComputedStyle(end, '::after').paddingLeft).toBe('6px')
  const kept = () => parseFloat(getComputedStyle(end, '::after').width)
  expect(kept()).toBeCloseTo(timeRoom(harness.container, 6, 38), 1)
  harness.container.querySelector<HTMLElement>('[data-phone-chat-bubble]')!.style.setProperty('--gg-phone-message-meta-size', '24px')
  expect(kept()).toBeGreaterThan(38)
  expect(kept()).toBeCloseTo(timeRoom(harness.container, 6, 38), 1)
})

for (const theme of ['light', 'dark'] as const) {
  it(`${theme}: uses signed agent name ink only in the phone chat bubble`, async () => {
    await page.viewport(390, 844)
    writeThemePreference(theme)
    harness = createReactHarness()
    const id = 'signed-test-agent'
    const member = { ...sender, id, type: 'agent' } as MemberProfileCardModel
    const msg = message({ id: 'hue-test', sender_user_id: id, content: 'Compare the signed color.' })
    await renderWithAppProviders(harness, <ThemeProvider>{[true, false].map(compactMobile => <MessageBubble key={String(compactMobile)} msg={msg}
      memberProfile={member} compactMobile={compactMobile} isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />)}</ThemeProvider>)
    const names = harness.container.querySelectorAll<HTMLElement>('[data-message-sender-name]')
    expect(names).toHaveLength(2)
    expect(getComputedStyle(names[0]).getPropertyValue('--member-hue').trim()).toBe('200')
    expect(getComputedStyle(names[1]).getPropertyValue('--member-hue').trim()).toBe(String(memberNameHue(id)))
    expect(getComputedStyle(names[0]).fontSize).toBe('10px')
    expect(getComputedStyle(names[0]).lineHeight).toBe('14px')
    expect(getComputedStyle(names[0]).fontWeight).toBe('400')
    const phone = names[0].closest('[data-phone-chat-bubble]')!
    expect(getComputedStyle(phone.querySelector('.gg-md')!).lineHeight).toBe('19px')
    const time = getComputedStyle(phone.querySelector('.msg-time')!)
    expect(time.fontSize).toBe('10px')
    expect(time.lineHeight).toBe('14px')
    expect(getComputedStyle(names[1]).fontWeight).toBe('600')
  })
}
