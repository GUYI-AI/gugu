import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatBottomDock } from '@/components/chat/ChatBottomDock'
import { ChatMessageComposer } from '@/components/chat/ChatMessageComposer'
import { MessageBubble } from '@/components/chat/MessageBubble'
import { SystemMessageNotice } from '@/components/chat/SystemMessageNotice'
import { RunningTokenBar } from '@/components/agentStatus/RunningTokenBar'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { writeDevicePreferences } from '@/lib/devicePreferences'
import { ThemeProvider } from '@/store/theme'
import { createReactHarness, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@gugu/session-shared/running-glyph.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerAgentsCatalog'

vi.mock('@/lib/supabase', async original => ({ ...await original<object>(), chatDb: { rpc: async (_name: string, args: { p_to_user_ids?: string[] | null }) => ({ error: null,
  data: { directed: !!args.p_to_user_ids, everyone: false, everyoneAccepted: false, activeIds: [], agentIds: ['lead'], rawActiveCount: 0, blockedCount: 0, recipientIds: args.p_to_user_ids ?? [] } }) } }))

const HOOKS = ['CI', 'Nightly (mac mini) done', 'CI (mac mini) nightly build done']
const LEAD = '总管（release 12）'
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { harness.cleanup(); document.documentElement.removeAttribute('style'); document.documentElement.removeAttribute('data-phone-shell') })

/** What a 375-wide phone with a larger system font cut off: every line of text is as high as its box, whatever the scale. */
it.each([1, 1.25, 1.5, 2])('at %sx system text nothing in the phone chat is cut off', async scale => {
  await page.viewport(375, 817)
  setLocalePreference('en-US')
  writeDevicePreferences({ composerListeningHint: true, composerMentionHint: true, composerListeningIntroSeen: true })
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end'
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
    {HOOKS.map(name => <MessageBubble key={name} msg={message({ id: name, is_mine: false, sender_user_id: null as unknown as string, content: 'Done.', via_webhook: 'hook', via_webhook_name: name })}
      compactMobile isGroup onReaction={() => {}} onQuote={() => {}} onForward={() => {}} onDelete={() => {}} />)}
    <ChatBottomDock reserve={false} running above={<RunningTokenBar previewChatId={null} tokens={[{ id: 'lead', name: LEAD, avatarUrl: null, avatarSeed: 'lead', stateKey: 'running', toolCount: 0, lastActiveAt: null }]} />}>
      <ChatMessageComposer chatId={`text-${scale}`} currentUserId="owner" isGroupChat groupMembers={[{ id: 'lead', name: LEAD, type: 'agent' }]} groupAgents={[]} onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
    </ChatBottomDock>
  </LocalizationProvider></ThemeProvider>)
  await until('the composer', () => !!harness.container.querySelector('[contenteditable]'))
  const of = (selector: string) => harness.container.querySelector<HTMLElement>(selector)!
  const tall = (element: HTMLElement) => expect(element.scrollHeight, element.className).toBeLessThanOrEqual(element.clientHeight)
  tall(of('[data-slot="composer-input"]'))
  tall(of('.rtb-nm'))
  if (scale <= 1.5) expect(of('[data-slot="composer-input"]').getBoundingClientRect().height).toBe(48)
  expect(of('.rtb-pill').getBoundingClientRect().height).toBe(Math.max(20, 16 * scale + 2))
  // The name gives way, the tag does not: "W.." said nothing.
  const tags = [...harness.container.querySelectorAll<HTMLElement>('[data-message-webhook-tag]')]
  expect(tags).toHaveLength(HOOKS.length)
  for (const tag of tags) {
    expect(tag.firstElementChild!.scrollWidth).toBeLessThanOrEqual(tag.firstElementChild!.clientWidth)
    expect(tag.getBoundingClientRect().right).toBeLessThanOrEqual(tag.closest('[data-message-bubble]')!.getBoundingClientRect().right)
  }
  await userEvent.click(of('[contenteditable]'))
  await userEvent.keyboard('@')
  await userEvent.click(page.getByRole('option').first())
  await until('who is notified', () => !!of('.composer-notification-label'))
  // The capsule sits in the key row, between the editor key and the microphone; the composer grows no row above the text.
  await untilStable('the card settles at its height', () => of('[data-slot="composer-bar"]').getBoundingClientRect().height)
  const notice = of('.composer-notification').getBoundingClientRect(), bar = of('[data-slot="composer-bar"]').getBoundingClientRect()
  const keys = of('[data-slot="composer-phone-chat-tools"]').getBoundingClientRect(), text = of('[contenteditable]').getBoundingClientRect()
  expect(notice.top).toBeGreaterThanOrEqual(text.bottom)
  expect(notice.bottom).toBeLessThanOrEqual(bar.bottom)
  expect(notice.left).toBeGreaterThanOrEqual(bar.left)
  expect(notice.right).toBeLessThanOrEqual(keys.left)
  if (scale <= 1.25) expect(notice.height).toBe(24)
  if (scale <= 1.25) expect(of('.composer-notification-label').scrollWidth).toBeLessThanOrEqual(of('.composer-notification-label').clientWidth)
})

const LONG = 'Payment reconciliation worker for the finance team'
it.each([1, 1.25])('at %sx a long name stays on the screen: in the @ list, in the draft and in the topic notice', async scale => {
  await page.viewport(375, 817)
  setLocalePreference('en-US')
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end'
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
    <SystemMessageNotice onOpenTopic={() => {}} message={message({ id: 'topic', content_type: 'system', client_message_id: 'topic-opened:t', content: `Alex 开了话题:${LONG}` })} />
    <ChatBottomDock reserve={false}>
      <ChatMessageComposer chatId={`long-${scale}`} currentUserId="owner" isGroupChat groupMembers={[{ id: 'lead', name: LONG, type: 'agent', ownerDisplayName: 'Sam' }, { id: 'kim', name: 'Kim', type: 'human' }]} groupAgents={[]} onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
    </ChatBottomDock>
  </LocalizationProvider></ThemeProvider>)
  await until('the composer', () => !!harness.container.querySelector('[contenteditable]'))
  const inside = (element: Element, box: Element) => {
    const a = element.getBoundingClientRect(), b = box.getBoundingClientRect()
    expect(a.left).toBeGreaterThanOrEqual(b.left)
    expect(a.right).toBeLessThanOrEqual(b.right)
  }
  const link = harness.container.querySelector('[data-testid="topic-opened-link"]')!
  inside(link, link.parentElement!)
  const editor = harness.container.querySelector<HTMLElement>('[contenteditable]')!
  await userEvent.click(editor)
  await userEvent.keyboard('Happy gyp @')
  const option = page.getByRole('option').first()
  await expect.element(option).toBeVisible()
  const list = option.element().closest('[role="listbox"]')!
  inside(list, document.documentElement)
  // The secondary label fits whatever width is left; the name is the primary label.
  const owner = [...option.element().querySelectorAll('span')].find(one => !one.children.length && one.textContent === "Sam's agent")!
  inside(owner, list)
  await userEvent.click(option)
  await until('the mention', () => !!editor.querySelector('[data-mention-id]'))
  // One block, as in the sent message: a line at most, cut with an ellipsis, and the words after it go on from there.
  await userEvent.keyboard('look @')
  await userEvent.click(page.getByRole('option', { name: 'Kim' }))
  await until('the short mention', () => editor.querySelectorAll('[data-mention-id]').length === 2)
  await userEvent.keyboard('now')
  const [long, short] = [...editor.querySelectorAll<HTMLElement>('[data-mention-id]')]
  inside(long, editor)
  const name = long.querySelector('span')!
  expect(name.scrollWidth).toBeGreaterThan(name.clientWidth)
  expect(long.getClientRects()).toHaveLength(1)
  expect(short.getClientRects()).toHaveLength(1)
  const words = document.createRange()
  const look = [...editor.querySelector('p')!.childNodes].find(one => one.textContent === ' look ')!
  words.selectNodeContents(look)
  // The space stays at the end of the long name's line: the next line starts with the word.
  expect(words.getClientRects()[0].top).toBeLessThan(long.getBoundingClientRect().bottom)
  words.selectNodeContents(editor.querySelector('p')!.lastChild!)
  expect(words.getBoundingClientRect().top).toBeLessThan(short.getBoundingClientRect().bottom)
  expect(words.getBoundingClientRect().left).toBeGreaterThanOrEqual(short.getBoundingClientRect().right - 0.5)
})


it.each([
  { label: 'english-phone', width: 375, scale: 1.25, locale: 'en-US', name: 'Finance reconciliation lead', owner: 'Alexandra of the accounts department', queued: 'Director (release coordination)' },
  { label: 'chinese-phone', width: 375, scale: 1, locale: 'zh-CN', name: '财务月末核账智能体', owner: '陈默（财务部门账务核对工作小组负责人）', queued: LEAD },
  { label: 'desktop', width: 1024, scale: 1, locale: 'zh-CN', name: '财务月末核账智能体', owner: '陈默', queued: LEAD },
] as const)('shows the primary mention name and uses the free space in the queue: $label', async ({ label, width, scale, locale, name, owner, queued }) => {
  await page.viewport(width, 700)
  setLocalePreference(locale)
  if (width === 375) document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end'
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
    <ChatBottomDock reserve={false} running above={<RunningTokenBar previewChatId={null} tokens={[{ id: 'queue', name: queued, avatarUrl: null, avatarSeed: 'queue', stateKey: 'running', toolCount: 0, lastActiveAt: null }]} />}>
      <ChatMessageComposer chatId={label} currentUserId="owner" isGroupChat groupMembers={[{ id: 'lead', name, type: 'agent', ownerDisplayName: owner }]} groupAgents={[]} onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})} />
    </ChatBottomDock>
  </LocalizationProvider></ThemeProvider>)
  const editor = harness.container.querySelector<HTMLElement>('[contenteditable]')!
  const capture = import.meta.env.VITE_Q667_CAPTURE
  if (capture) await page.screenshot({ animations: 'disabled', path: `__screenshots__/q667-${capture}-${label}-queue.png` })
  await userEvent.click(editor)
  await userEvent.keyboard('@')
  const option = page.getByRole('option').first()
  await expect.element(option).toBeVisible()
  const leaf = (predicate: (value: string) => boolean) => [...option.element().querySelectorAll('span')].find(el => !el.children.length && predicate(el.textContent ?? ''))!
  const primary = leaf(value => value === name), secondary = leaf(value => value.includes(owner))
  const queueName = harness.container.querySelector<HTMLElement>('.rtb-nm')!
  const fits = (el: HTMLElement) => el.scrollWidth <= el.clientWidth
  if (capture) await page.screenshot({ animations: 'disabled', path: `__screenshots__/q667-${capture}-${label}-mentions.png` })
  expect(fits(primary)).toBe(true)
  expect(fits(queueName)).toBe(true)
  if (label === 'english-phone') {
    const style = getComputedStyle(secondary)
    expect(style.textOverflow).toBe('ellipsis')
    expect(secondary.clientWidth + 0.5).toBeGreaterThanOrEqual(parseFloat(style.fontSize))
    expect(fits(secondary)).toBe(false)
  }
  if (label === 'desktop') expect(fits(secondary)).toBe(true)
})
