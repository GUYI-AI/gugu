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

// `lookup.wait` holds the answer to who a draft notifies; `lookup.active` are the agents that listen without a mention.
const lookup = vi.hoisted(() => ({ active: [] as string[], wait: undefined as Promise<void> | undefined }))
vi.mock('@/lib/supabase', async original => ({ ...await original<object>(), chatDb: { rpc: async (_name: string, args: { p_to_user_ids?: string[] | null }) => {
  await lookup.wait
  return { error: null, data: { directed: !!args.p_to_user_ids, everyone: false, everyoneAccepted: false, activeIds: lookup.active, agentIds: ['lead', ...lookup.active],
    rawActiveCount: lookup.active.length, blockedCount: 0, recipientIds: args.p_to_user_ids ?? lookup.active } }
} } }))

const HOOKS = ['CI', 'Nightly (mac mini) done', 'CI (mac mini) nightly build done']
const LEAD = '总管（release 12）'
let harness: ReturnType<typeof createReactHarness>
afterEach(() => { lookup.active = []; lookup.wait = undefined; harness.cleanup(); document.documentElement.removeAttribute('style'); document.documentElement.removeAttribute('data-phone-shell') })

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
    <ChatBottomDock reserve={false} running above={<RunningTokenBar previewChatId={null} tokens={[{ id: 'lead', name: LEAD, avatarUrl: null, avatarSeed: 'lead' }]} />}>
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
  // One line in its 24px capsule, or two where long words or larger text need them beside the keys.
  expect(notice.height).toBeLessThanOrEqual(Math.max(24, 2 * parseFloat(getComputedStyle(of('.composer-notification-label')).lineHeight)) + 1)
  if (scale <= 1.25) expect(of('.composer-notification-label').scrollWidth).toBeLessThanOrEqual(of('.composer-notification-label').clientWidth)
})

const TEAM = Array.from({ length: 16 }, (_, i) => ({ id: `agent-${i}`, name: `Agent ${i}`, type: 'agent' as const }))
async function mountRoom(chatId: string, { scale = 1, locale = 'en-US' as 'en-US' | 'zh-CN', people = TEAM as { id: string; name: string; type: 'agent' | 'human' }[], rosterRead = true } = {}) {
  await page.viewport(375, 817)
  setLocalePreference(locale)
  writeDevicePreferences({ composerListeningHint: true, composerMentionHint: true })
  document.documentElement.setAttribute('data-phone-shell', '')
  document.documentElement.style.setProperty('--text-scale', String(scale))
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end'
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider><ChatBottomDock reserve={false}>
    <ChatMessageComposer chatId={chatId} currentUserId="owner" isGroupChat groupMembers={people} onSend={vi.fn(async () => {})} onSendAttachments={vi.fn(async () => {})}
      groupAgents={!rosterRead ? null : people.filter(one => one.type === 'agent').map(({ id }) => ({ id, type: 'agent', role: 'member', account_status: 'active', listen_mode: lookup.active.length ? 'active' : 'passive' }))} />
  </ChatBottomDock></LocalizationProvider></ThemeProvider>)
  await until('the composer', () => !!harness.container.querySelector('[contenteditable]'))
  const of = (selector: string) => harness.container.querySelector<HTMLElement>(selector)!
  // The field keeps its natural height while the card is on its way to it (usePhoneCardMotion): one entry a move of the card.
  const heights: number[] = []
  const watch = new ResizeObserver(([{ target }]) => { const { height } = target.getBoundingClientRect(); if (target.isConnected && heights.at(-1) !== height) heights.push(height) })
  watch.observe(of('[data-slot="composer-input"]'))
  await until('the empty card', () => heights.length === 1)
  await userEvent.click(of('[contenteditable]'))
  return { of, heights, notice: () => of('.composer-notification')?.textContent ?? null }
}
const hold = () => { let release = () => {}; lookup.wait = new Promise<void>(resolve => { release = resolve }); return () => release() }

it.each([
  { scale: 1, locale: 'zh-CN', listening: true, says: '通知 16 个智能体' }, { scale: 1.25, locale: 'zh-CN', listening: true, says: '通知 16 个智能体' },
  { scale: 1, locale: 'en-US', listening: true, says: 'Notify 16 agents' }, { scale: 1.25, locale: 'en-US', listening: true, says: 'Notify 16 agents' },
  { scale: 1.25, locale: 'zh-CN', listening: false, says: '不通知智能体' }, { scale: 1.25, locale: 'en-US', listening: false, says: 'No agents notified' },
] as const)('at $scale× the card rises once for "$says", with the first character, and the words are whole', async ({ scale, locale, listening, says }) => {
  lookup.active = listening ? TEAM.map(agent => agent.id) : []
  const { of, heights, notice } = await mountRoom(`rise-${scale}-${locale}-${listening}`, { scale, locale })
  const answer = hold()
  await userEvent.keyboard('o')
  await until('the row is held for the answer', () => heights.length === 2)
  expect(notice()).toBe('')
  if (scale === 1) expect(heights).toEqual([48, 70])
  answer()
  await until('who is notified', () => !!notice()?.includes(says))
  // Whole, in the key row, clear of the keys at its end: with one line, with the editor key beside it, and with two lines.
  const whole = () => {
    const label = of('.composer-notification-label'), capsule = of('.composer-notification').getBoundingClientRect()
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth)
    expect(capsule.right).toBeLessThanOrEqual(of('[data-slot="composer-phone-chat-tools"]').getBoundingClientRect().left)
    expect(capsule.top).toBeGreaterThanOrEqual(of('[contenteditable]').getBoundingClientRect().bottom)
  }
  whole()
  // The draft grows up to the width at which the editor key comes: still one line, still the same card.
  while (!of('[data-phone-multiline]')) await userEvent.keyboard('o')
  whole()
  expect(heights).toHaveLength(2)
  await userEvent.keyboard('k'.repeat(20))
  await until('a second line', () => heights.length === 3)
  whole()
})

it('the card stays while the recipients change, and falls once when the draft is emptied', async () => {
  lookup.active = TEAM.map(agent => agent.id)
  const { of, heights, notice } = await mountRoom('stay')
  await userEvent.keyboard('ok @')
  await until('everyone listening', () => notice() !== null && notice()!.includes('Notify 16 agents'))
  // Each change asks again, and slowly: the row says nothing until the answer, and the card does not move.
  let answer = hold()
  await userEvent.click(page.getByRole('option').first())
  await until('the named one is being looked up', () => notice() === '')
  answer()
  await until('the named one', () => !!notice()?.includes('Only notify Agent 0'))
  answer = hold()
  while (of('[contenteditable] [data-mention-id]')) await userEvent.keyboard('{Backspace}')
  await until('the rest are being looked up', () => notice() === '')
  answer()
  await until('everyone listening again', () => !!notice()?.includes('Notify 16 agents'))
  expect(heights).toEqual([48, 70])
  while (of('[contenteditable]').textContent) await userEvent.keyboard('{Backspace}')
  await until('the empty card', () => heights.length === 3)
  await untilStable('the card settles', () => of('[data-slot="composer-bar"]').getBoundingClientRect().height)
  expect(heights).toEqual([48, 70, 48])
  expect(notice()).toBeNull()
  // Two lines emptied at once fall in one go too, not by way of one line.
  await userEvent.keyboard('k'.repeat(50))
  await until('two lines', () => heights.at(-1) === 94)
  await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}{Backspace}')
  await untilStable('the card settles', () => of('[data-slot="composer-bar"]').getBoundingClientRect().height)
  expect(heights).toEqual([48, 70, 48, 70, 94, 48])
})

it('a room whose own members are not read, or cannot be, still says who is notified', async () => {
  lookup.active = TEAM.map(agent => agent.id)
  const { heights, notice } = await mountRoom('unread', { rosterRead: false })
  const answer = hold()
  await userEvent.keyboard('ok')
  await until('the row is held', () => heights.length === 2)
  expect(notice()).toBe('')
  answer()
  await until('who is notified', () => !!notice()?.includes('Notify 16 agents'))
  expect(heights).toEqual([48, 70])
})

it('in full-screen editing the line stands in the key row, between the editor key and the microphone', async () => {
  lookup.active = TEAM.map(agent => agent.id)
  const { of, notice } = await mountRoom('full')
  await userEvent.keyboard('k'.repeat(125))
  await until('who is notified', () => !!notice()?.includes('Notify 16 agents'))
  const place = () => {
    const line = of('.composer-notification').getBoundingClientRect(), keys = of('[data-slot="composer-phone-chat-tools"]').getBoundingClientRect(), editor = of('[data-phone-editor-toggle]').getBoundingClientRect()
    return { left: line.left - editor.right, up: keys.bottom - line.bottom, clear: keys.left - line.right, editor: Math.abs(editor.top + editor.height / 2 - line.top - line.height / 2) }
  }
  const faces = () => [...harness.container.querySelectorAll('.composer-notification-avatar')].filter(face => face.checkVisibility()).length
  const compact = place()
  expect(faces()).toBe(3)
  const same = (when: string) => {
    const now = place()
    expect(now.up, when).toBeCloseTo(compact.up, 0)
    expect(now.left, when).toBeCloseTo(compact.left, 0)
    expect(now.editor, when).toBeCloseTo(compact.editor, 0)
    expect(now.clear, when).toBeGreaterThanOrEqual(0)
    expect(faces(), when).toBe(3)
  }
  // The row moves as one, at the start, on the way and at the end, up and back.
  const follow = async (way: string, then = () => same(`${way} done`)) => {
    const moving = () => of('[data-slot="composer"]')?.getAnimations({ subtree: true }).filter(one => one.effect?.getTiming().duration === 250) ?? []
    await until(`the editor ${way}`, () => moving().length > 0)
    const parts = moving()
    for (const part of parts) part.pause()
    for (const at of [0, 60, 125, 200, 249]) {
      for (const part of parts) part.currentTime = at
      same(`${way} ${at}ms`)
    }
    for (const part of parts) part.play()
    await until(`the editor has gone ${way}`, () => moving().length === 0)
    then()
  }
  await userEvent.click(of('[data-phone-editor-toggle]'))
  await follow('up')
  expect(of('[data-phone-expanded]')).toBeTruthy()
  await userEvent.click(of('[data-phone-editor-toggle]'))
  await follow('down')
  expect(of('[data-phone-expanded]')).toBeNull()
  // Cut to one line up there, it comes down beside the editor key, which goes once it is down.
  await userEvent.click(of('[data-phone-editor-toggle]'))
  await follow('up')
  const textTop = () => of('[contenteditable]').getBoundingClientRect().top + parseFloat(getComputedStyle(of('[contenteditable]')).borderTopWidth)
  const twoLines = textTop()
  await userEvent.click(of('[contenteditable]'))
  await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}ok')
  await until('one line', () => of('[contenteditable]').textContent === 'ok' && !!notice()?.includes('Notify 16 agents'))
  expect(textTop()).toBe(twoLines)
  await userEvent.click(of('[data-phone-editor-toggle]'))
  await follow('down', () => expect(of('[data-phone-editor-toggle]')).toBeNull())
})

it.each([
  { width: 320, scale: 1, locale: 'zh-CN', says: '通知 16 个智能体' }, { width: 320, scale: 1, locale: 'en-US', says: 'Notify 16 agents' },
  { width: 320, scale: 1.25, locale: 'zh-CN', says: '通知 16 个智能体' }, { width: 320, scale: 1.25, locale: 'en-US', says: 'Notify 16 agents' },
  { width: 360, scale: 1.25, locale: 'en-US', says: 'Notify 16 agents' }, { width: 375, scale: 1.25, locale: 'en-US', says: 'Notify 16 agents' },
] as const)('at $width px and $scale× a long draft cuts no word of "$says", on the card and full screen', async ({ width, scale, locale, says }) => {
  lookup.active = TEAM.map(agent => agent.id)
  const { of, notice } = await mountRoom(`narrow-${width}-${scale}-${locale}`, { scale, locale })
  // The App holds the composer 12px in from each side of the screen.
  harness.container.style.padding = '0 12px'
  await page.viewport(width, 817)
  await userEvent.keyboard('k'.repeat(125))
  await until('who is notified', () => !!notice()?.includes(says))
  const whole = async (where: string) => {
    await untilStable('the card settles', () => of('[data-slot="composer-bar"]').getBoundingClientRect().height)
    const label = of('.composer-notification-label')
    expect(label.scrollWidth, where).toBeLessThanOrEqual(label.clientWidth)
    expect(label.scrollHeight, where).toBeLessThanOrEqual(label.clientHeight)
    expect(of('.composer-notification').getBoundingClientRect().right, where).toBeLessThanOrEqual(of('[data-slot="composer-phone-chat-tools"]').getBoundingClientRect().left)
  }
  await whole('on the card')
  await userEvent.click(of('[data-phone-editor-toggle]'))
  await until('full screen', () => !!of('[data-phone-expanded]') && of('[data-slot="composer"]').getAnimations({ subtree: true }).every(one => one.playState === 'finished'))
  await whole('full screen')
})

it('a phone draft in a room without agents keeps its one-line card', async () => {
  const answer = hold()
  const { heights, notice } = await mountRoom('people-only', { people: [{ id: 'kim', name: 'Kim', type: 'human' }] })
  await userEvent.keyboard('ok')
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  answer()
  await new Promise<void>(resolve => setTimeout(resolve, 50))
  expect(heights).toEqual([48])
  expect(notice()).toBeNull()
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
    <ChatBottomDock reserve={false} running above={<RunningTokenBar previewChatId={null} tokens={[{ id: 'queue', name: queued, avatarUrl: null, avatarSeed: 'queue' }]} />}>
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
