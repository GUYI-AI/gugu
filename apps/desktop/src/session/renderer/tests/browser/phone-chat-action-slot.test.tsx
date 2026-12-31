import { Capacitor } from '@capacitor/core'
import { act, createRef, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { readRecentPhotoFile } from '@/mobile/phone-device/recentPhotos'
import { registerImageViewerHost, type ImageViewerItem } from '@/lib/imageViewer'
import { cdp, page } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { pressBack } from '@/components/ui/sheetStack'
import { AgentWatchScreen } from '@/components/session-watch/AgentWatchChrome'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { PhoneChatPage, type PhoneChatPageHandle } from '@/mobile/PhoneChatPage'
import { PhoneComposerControl, PhoneComposerControlRow } from '@/mobile/composer/PhoneComposerControls'
import { PhoneWorkGlyph } from '@/mobile/composer/PhoneSessionGlyphs'
import { LocalizationProvider, getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { ThemeProvider } from '@/store/theme'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { publishRendererSession } from '@/lib/sessionPublication'
import { writeExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import type { StickerLibraryItem, StickerPage } from '@/lib/stickers/stickerLibraryModels'
import { pigeonPackItems } from '@/components/chat/sticker-library/pigeonPack'
import { chat, createReactHarness, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/components/session-watch/agent-watch.css'
import '@/components/session-watch/phone-conversation.css'
import '@/i18n/registerMessagingCatalog'
import { setKeyboardInset } from '@gugu/session-ui/react/primitives'

vi.mock('@/lib/chat', async original => ({
  ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble'),
}))
// Photo fixtures are read when the attachment sheet opens.
const recentPhotos = vi.hoisted(() => ({ count: 1 }))
vi.mock('@/mobile/phone-device/recentPhotos', () => ({
  recentPhotosAvailable: () => true, askForRecentPhotosOnce: async () => {},
  readRecentPhotoThumbnail: async (id: string) => recentPhotos.count === 1 ? null
    : 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 64"><rect width="80" height="64" fill="hsl(${Number(id) * 31} 54% 75%)"/><path d="m0 56 27-30 23 19 16-13 14 18v14H0z" fill="#505c62"/></svg>`),
  readRecentPhotos: async () => Array.from({ length: recentPhotos.count }, (_, index) => ({
    id: String(index + 1), version: String(index + 1), name: 'photo-' + (index + 1) + '.png', mime_type: 'image/png',
  })),
  readRecentPhotoFile: vi.fn(),
}))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'synthetic-key',
}))
const stickerFixture = vi.hoisted(() => ({
  items: [] as StickerLibraryItem[], offline: false,
}))
vi.mock('@/lib/stickers/stickerLibraryRepository', async original => ({
  ...await original<object>(),
  listStickerPage: async (_account: string, _filter: unknown, _cursor: unknown, signal?: AbortSignal): Promise<StickerPage> => {
    if (stickerFixture.offline) await new Promise<void>((_, reject) => {
      if (signal?.aborted) return reject(signal.reason)
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    return { items: stickerFixture.items, next: null }
  },
}))
vi.mock('@/hooks/useNetworkOnline', async original => {
  const { useNetworkOnline } = await original<typeof import('@/hooks/useNetworkOnline')>()
  return { useNetworkOnline: () => useNetworkOnline() && !stickerFixture.offline }
})
let permissionName = '完全访问'
let permissionChange: (() => void) | undefined = () => {}
vi.mock('@/components/chat/useConversationOptions', () => ({
  useConversationOptions: () => ({
    props: { permissionModeOptions: { full: { name: permissionName, destructive: true } }, selectedPermissionMode: 'full', onPermissionModeChange: permissionChange },
    confirmation: null, steers: false,
  }),
}))
vi.mock('@/components/session-watch/useSessionLifeView', () => ({ useSessionLifeView: () => ({ view: null, error: null }) }))
vi.mock('@/lib/attachmentsEndpoint', async original => ({
  ...await original<object>(), placeFolderFile: async (file: File) => ({ itemId: 'fixture-image', name: file.name }),
}))

const initialLocale = getLocaleSnapshot().preference
const initialTheme = readThemePreference()
const captureStage = import.meta.env.VITE_PHONE_CHAT_ACTIONS_CAPTURE
const one = '好的，先这样'
const sessionId = 'wechat-fixture-session'
const name = '咕咕项目组'
const timeline = () => ({
  ...emptyAgentWatchTimeline(),
  turns: [{
    id: sessionId + ':turn:s1', seq: 1, initiator: 'user' as const, outcome: { kind: 'done' as const },
    startedAt: 1796873785000, endedAt: 1796873880000,
    items: [
      { kind: 'message' as const, role: 'user' as const, id: 'ask', seq: 0, text: '桌面宽度也检查一下。' },
      { kind: 'message' as const, role: 'assistant' as const, id: 'answer', seq: 1, text: '桌面宽度没有变化，测试全过。改动只在手机外壳那一层。' },
    ],
  }],
})

let harness: ReturnType<typeof createReactHarness> | undefined
afterEach(() => {
  stickerFixture.items = []
  stickerFixture.offline = false
  recentPhotos.count = 1
  harness?.cleanup()
  harness = undefined
  setLocalePreference(initialLocale)
  writeThemePreference(initialTheme)
  publishRendererSession('SIGNED_OUT', null)
})

function PhoneShell({ children }: { children: ReactNode }) {
  return <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" data-gugu-shell-phase="active"
    style={{ display: 'flex', width: '100vw', flexDirection: 'column', position: 'fixed', left: 0, overflow: 'hidden', background: 'var(--ta-panel-bg)' }}>
    {children}
  </PhoneViewportShell>
}

async function mount(surface: 'im' | 'agent', theme: 'light' | 'dark', phone: boolean, {
  height = phone ? 704 : 670, width = phone ? 347 : 1000, queued = false, account = 'user-1', kind = 'group' as 'group' | 'topic',
} = {}) {
  await page.viewport(width, height)
  setLocalePreference('zh-CN')
  writeThemePreference(theme)
  writeExpressionPreferences(account, { recent: [] })
  harness = createReactHarness()
  harness.container.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg)'
  const source = chat({ id: 'wechat-fixture-source', kind: 'group', name })
  const active = kind === 'topic' ? chat({ id: 'wechat-fixture-topic', kind: 'topic', name: '发版清单', source_chat_id: source.id }) : chat({ id: 'wechat-fixture-group', kind: 'group', name })
  const people = [
    ['white', '白石', '麦克风那版稿子已经交给管理审了。', '22'],
    ['jun', '俊杰', '好，审过就进开发。', '26'],
    ['eng', '研发经理', '今晚发版清单我整理好了，在话题里。', '30'],
    ['lin', '小林', '我这边安卓修好了，等 CI。', '34'],
    ['jun', '俊杰', '辛苦，等绿了一起合。', '38'],
  ] as const
  const identitiesById = Object.fromEntries(people.map(([id, display_name]) => [id, displayIdentity(id, { display_name })]))
  const state = chatWindowStub()
  state.write(active.id, () => people.map(([id, , content, minute], index) => message({
    id: 'sample-' + index, chat_id: active.id, seq: index + 1, sender_user_id: id, content,
    created_at: '2026-12-10T11:' + minute + ':00.000+08:00',
  })))
  if (phone) publishRendererSession('SIGNED_IN', { user: { id: account } } as never)
  const onAgentSend = vi.fn(async () => {})
  const onImSend = vi.fn(async (_text: string) => "fixture-sent-text")
  const onImFiles = vi.fn(async () => "fixture-sent-files")
  const conversations: typeof state.conversations = {
    ...state.conversations,
    actions: (...args) => ({ ...state.conversations.actions(...args), sendMessage: onImSend, sendAttachments: onImFiles }),
  }
  const im = <ChatAreaPanel imPage chatId={active.id} mobile={phone} navigationTarget onBack={() => {}} />
  const agent = <AgentWatchScreen title="Codex" testId="agent-watch-timeline-page" bodyFill onBack={() => {}}>
    <SessionConversation timeline={{ ...timeline(), queuedPrompts: queued ? [
      { id: 'sample-queued', text: '再核一次 347 宽的设置页。' },
    ] : [] }} deviceId="wechat-fixture-host" sessionId={sessionId} agentName="Codex" agentUserId="fixture-agent" harness="codex"
      // The phone page's own arrangement: Work below the draft owns permissions even during editing.
      sessionRuntime="acp" permissionsInWork={phone} composerControls={phone ? () => <PhoneComposerControlRow><PhoneComposerControl data-session-work="" label="Work" icon={<PhoneWorkGlyph />} testId="agent-watch-create-model-device" onClick={() => {}} /></PhoneComposerControlRow> : undefined} respondingItemId={null} onRespond={vi.fn()} onSend={onAgentSend}
      agentWorking={queued} onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()} nativeRecord />
  </AgentWatchScreen>
  const phonePage = surface === 'im' ? <PhoneChatPage ref={createRef<PhoneChatPageHandle>()} mobile shown enabled desktopShown={false}
    place={active.id} onBack={() => {}}><div className="flex min-h-0 min-w-0 flex-[1_1_auto]">{im}</div></PhoneChatPage> : agent
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
    {phone ? <PhoneShell>{phonePage}</PhoneShell> : surface === 'im' ? im : agent}
  </LocalizationProvider></ThemeProvider>, {
    auth: { id: account, avatarUrl: '' },
    contacts: {}, chat: { ...state, conversations, activeChat: active, activeChatId: active.id, chats: kind === 'topic' ? [active, source] : [active], identitiesById },
  })
  const root = harness.container
  await until('actual editor and microphone mount', () => !!root.querySelector('[data-slot="composer"] [contenteditable]') &&
    !!root.querySelector('[data-slot="composer"] [data-voice-microphone]'))
  expect(!!root.querySelector('[data-slot="composer"][data-phone-capsule]')).toBe(phone)
  await document.fonts.ready
  await settle()
  return { root, onAgentSend, onImSend, onImFiles }
}

// Taken before a test fakes requestAnimationFrame, for waits that must still see real frames.
const realFrame = window.requestAnimationFrame.bind(window)

async function settle() {
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

type Editor = HTMLElement & { editor: { commands: { setContent: (html: string) => void; focus: (at: 'end') => void } } }
function view(root: HTMLElement) {
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  const editor = get<Editor>('[data-slot="composer-input"] [contenteditable]')
  const input = get('[data-slot="composer-input"]')
  const mic = get('[data-voice-microphone]')
  const expression = () => get<HTMLButtonElement>('[data-testid="chat-composer-expressions"]')
  const send = () => get<HTMLButtonElement>('[data-phone-send]')
  const attach = () => get<HTMLButtonElement>('[data-phone-attachment]')
  const height = () => input.getBoundingClientRect().height
  const center = (node: HTMLElement | null) => {
    if (!node) return null
    const { left, width, bottom } = node.getBoundingClientRect()
    return { x: left + width / 2, width, bottom }
  }
  const snapshot = () => ({
    height: height(), left: getComputedStyle(input).paddingLeft, width: editor.getBoundingClientRect().width,
    mic: center(mic), expression: center(expression()), plus: center(attach()), send: center(send()),
    micTranslate: getComputedStyle(mic.querySelector('svg')!).translate, editorLineHeight: getComputedStyle(editor).lineHeight,
  })
  return { get, editor, input, mic, expression, send, attach, snapshot }
}

async function setText(editor: Editor, text: string) {
  await act(async () => { editor.editor.commands.setContent('<p>' + text + '</p>') })
  await settle()
}

async function putPhoto(root: HTMLElement) {
  const picker = root.querySelector<HTMLInputElement>('input[type=file][multiple]')!
  const img = document.createElement('canvas')
  img.width = 80; img.height = 80
  const draw = img.getContext('2d')!
  draw.fillStyle = '#e4ad88'; draw.fillRect(0, 0, 80, 80)
  draw.fillStyle = '#405a73'; draw.beginPath(); draw.moveTo(0, 52); draw.lineTo(30, 34); draw.lineTo(80, 58); draw.lineTo(80, 80); draw.lineTo(0, 80); draw.fill()
  const content = await new Promise<Blob>(resolve => img.toBlob(value => resolve(value!), 'image/png'))
  const input = new DataTransfer()
  input.items.add(new File([content], '山景.png', { type: 'image/png' }))
  await act(async () => {
    picker.files = input.files
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await until('accepted, completed attachment tile', () => !!root.querySelector('[data-slot="composer-attachment"][data-state="done"]'))
  const tile = root.querySelector('[data-slot="composer-attachment"]')!
  await waitForEntranceSettled(tile)
  await settle()
}

const capture = (key: string) => captureStage && page.screenshot({ path: '__screenshots__/phone-chat-actions/' + captureStage + '/' + key + '.png' })
const variants = (['im', 'agent'] as const).flatMap(surface => (['light', 'dark'] as const).map(theme => ({ surface, theme })))
/** A key with two meanings draws both glyphs; this is the one on show. */
const shownGlyph = (key: Element) => key.querySelector(`[data-phone-glyphs='alt'] > :last-child svg, [data-phone-glyphs='main'] > :first-child svg`)!


// These small captures use the actual composer and isolated sample state, not the HTML prototype.
it('C F38–40: captures the draft and both real pickers at the 348 × 694 measured viewport', async () => {
  recentPhotos.count = 12
  stickerFixture.items = await Promise.all(pigeonPackItems.slice(0, 11).map(async (item): Promise<StickerLibraryItem> => ({
    id: item.id, name: item.name, tags: [], collectionId: null, favorite: true,
    thumbnail: await fetch(item.thumbnail).then(response => response.blob()),
    revision: 1, addedAt: '2026-12-01T00:00:00Z', lastPickedAt: null,
  })))
  const { root } = await mount('im', 'light', true, { width: 348, height: 694, account: 'c-fixture-expressions' })
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  const u = view(root)
  await setText(u.editor, '请核对键盘的发送键。<br>保持附件入口可用。')
  expect(u.get('[data-slot="composer"]').hasAttribute('data-phone-multiline')).toBe(true)
  await capture('C-F38-348x694')
  await setText(u.editor, '')
  await page.elementLocator(u.expression()).click()
  await expect.element(page.getByTestId('chat-composer-expression-panel')).toBeVisible()
  const tablist = page.getByRole('tablist')
  await expect.element(tablist).toBeVisible()
  expect(tablist.element().querySelectorAll('[role="tab"]')).toHaveLength(3)
  await waitForEntranceSettled(page.getByTestId('chat-composer-phone-panel').element())
  await capture('C-F39-emoji-348x694')
  const tabs = tablist.element().querySelectorAll<HTMLElement>('[role="tab"]')
  for (const [index, name] of [[2, 'pack'], [1, 'favorites']] as const) {
    await page.elementLocator(tabs[index]).click()
    await until(name + ' is selected', () => tabs[index].getAttribute('aria-selected') === 'true')
    if (name === 'favorites') await until('the real Favorite shelf displays its fixture tiles', () => !!root.querySelector('[data-sticker-window]'))
    await capture('C-F39-' + name + '-348x694')
  }
  await page.elementLocator(u.attach()).click()
  const panel = page.getByTestId('chat-composer-attach-panel')
  await expect.element(panel).toBeVisible()
  await waitForEntranceSettled(panel.element())
  for (const entry of ['photos', 'camera', 'file']) await expect.element(page.getByTestId('chat-composer-attach-' + entry)).toBeVisible()
  const grid = panel.element().querySelector<HTMLElement>('.gg-phone-recent-strip')!
  expect(grid.scrollWidth).toBeGreaterThan(grid.clientWidth)
  expect(grid.querySelectorAll('button')).toHaveLength(12)
  await capture('C-F40-348x694')
})

it('C S20: states that the unopened favorite shelf is waiting for network', async () => {
  stickerFixture.offline = true
  const { root } = await mount('im', 'light', true, { width: 348, height: 694, account: 'c-fixture-offline' })
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  await page.elementLocator(view(root).expression()).click()
  const tabs = page.getByRole('tablist')
  await expect.element(tabs).toBeVisible()
  await page.elementLocator(tabs.element().querySelectorAll<HTMLElement>('[role="tab"]')[1]).click()
  const notice = page.getByTestId('awaiting-network')
  await expect.element(notice).toBeVisible()
  await expect.element(notice).not.toHaveTextContent('暂无')
  await waitForEntranceSettled(page.getByTestId('chat-composer-phone-panel').element())
  await capture('C-S20-348x694')
})

it('C F50: a queued prompt is distinct from the composer at the 348 × 694 measured viewport', async () => {
  const { root } = await mount('agent', 'light', true, { width: 348, height: 694, queued: true })
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  const u = view(root)
  const band = u.get('[data-slot="composer-queued-prompts"]')
  const bar = u.get('[data-slot="composer-bar"]')
  expect(band.textContent).toContain('再核一次 347 宽的设置页。')
  expect(band.getBoundingClientRect().bottom).toBeLessThan(bar.getBoundingClientRect().top)
  expect(getComputedStyle(band).borderRadius).toBe('0px')
  expect(band.scrollWidth).toBe(band.clientWidth)
  await capture('C-F50-348x694')
})

it.each([
  { width: 347, theme: 'light' as const }, { width: 347, theme: 'dark' as const },
  { width: 360, theme: 'dark' as const },
  { width: 390, theme: 'light' as const }, { width: 390, theme: 'dark' as const },
])('keeps the chat draft toolbar and editor identity through compact, stacked and expanded states at $width px', async ({ width, theme }) => {
  const { root } = await mount('im', theme, true)
  await page.viewport(width, 844)
  const u = view(root)
  const shot = (state: string) => capture(`${width}-${theme}-${state}`)
  const header = root.querySelector<HTMLElement>('[data-chat-area-header]')!
  // U3 supersedes F35: 36px visible face inside a 44px hit target, centered at y=26.
  const headerBox = header.getBoundingClientRect()
  expect(headerBox.height).toBe(52)
  const heading = header.querySelector('.gg-phone-conversation-heading')!
  expect(getComputedStyle(heading).fontSize).toBe('15px')
  expect(getComputedStyle(heading).lineHeight).toBe('20px')
  expect(heading.getBoundingClientRect().height).toBe(36)
  expect(getComputedStyle(heading).fontWeight).toBe('600')
  expect(getComputedStyle(heading).getPropertyValue('-webkit-font-smoothing')).toBe('auto')
  const referenceIconColor = document.createElement('span')
  referenceIconColor.style.color = 'var(--fg)'
  header.append(referenceIconColor)
  const iconColor = getComputedStyle(referenceIconColor).color
  referenceIconColor.remove()
  const headerButtons = [...header.querySelectorAll('[data-slot="icon-button"]')]
  expect(headerButtons).toHaveLength(3)
  for (const button of headerButtons) {
    const box = button.getBoundingClientRect(), icon = button.querySelector('svg')!, glyph = icon.getBoundingClientRect()
    expect(box.width).toBe(44)
    expect(box.height).toBe(44)
    expect(box.top - headerBox.top).toBe(4)
    expect(glyph.width).toBe(20)
    expect(glyph.height).toBe(20)
    const face = getComputedStyle(button, '::before')
    expect([face.top, face.right, face.bottom, face.left]).toEqual(['4px', '4px', '4px', '4px'])
    expect(glyph.x + glyph.width / 2).toBe(box.x + box.width / 2)
    expect(glyph.y + glyph.height / 2).toBe(box.y + box.height / 2)
    expect(getComputedStyle(icon).strokeWidth).toBe('1.75px')
    expect(getComputedStyle(icon).color).toBe(iconColor)
  }

  const topicControl = root.querySelector<HTMLElement>('[data-testid="phone-room-topics"]')!
  expect(topicControl.getBoundingClientRect().height).toBe(32)
  expect(topicControl.getBoundingClientRect().width).toBe(44)
  expect(topicControl.querySelector('[data-phone-menu-direction]')).toBeNull()
  expect(topicControl.querySelector('svg')!.getBoundingClientRect().height).toBe(24)
  expect(topicControl.getBoundingClientRect().top).toBeGreaterThanOrEqual(u.get('[data-slot="composer-bar"]').getBoundingClientRect().bottom)
  const bubbles = [...root.querySelectorAll('[data-phone-chat-bubble]')].map(node => node.getBoundingClientRect())
  expect(bubbles).toHaveLength(5)
  for (let index = 1; index < bubbles.length; index++) expect(bubbles[index].top - bubbles[index - 1].bottom).toBe(12)
  const compact = u.snapshot()
  await shot('empty')
  expect(compact.height).toBe(48)
  expect(u.send()).toBeNull()
  const plus = u.attach()
  expect(getComputedStyle(u.mic.querySelector('svg')!).translate).toBe('none')
  const muted = theme === 'dark' ? 'rgb(161, 161, 161)' : 'rgb(104, 105, 107)'
  for (const button of [u.mic, plus!, u.expression()]) {
    expect(getComputedStyle(button).color).toBe(muted)
    const box = button.getBoundingClientRect()
    const icon = button.querySelector('svg')!.getBoundingClientRect()
    expect(icon.x + icon.width / 2).toBe(box.x + box.width / 2)
    expect(icon.y + icon.height / 2).toBe(box.y + box.height / 2)
    expect(getComputedStyle(button.querySelector('svg path')!).strokeWidth).toBe(button === plus ? '1.8px' : '1.75px')
  }
  expect(getComputedStyle(u.editor).getPropertyValue('-webkit-font-smoothing')).toBe('auto')
  expect(u.expression().querySelector('svg circle')!.getAttribute('r')).toBe('10')
  expect(u.expression().querySelector('svg path')!.getAttribute('d')).toBe('M8 14s1.5 2 4 2 4-2 4-2')
  expect(plus!.querySelector('svg path')!.getAttribute('d')).toContain('M12 5v14M5 12h14')
  await setText(u.editor, one)
  expect(topicControl.getBoundingClientRect().height).toBe(32)
  expect(u.attach()).toBe(plus)
  expect(u.send()).not.toBeNull()
  expect(u.snapshot().height).toBe(48)
  const independentActions = u.get('[data-slot="composer-phone-chat-tools"]')
  expect([...independentActions.querySelectorAll(':scope > button')]).toEqual([u.mic, u.send()])
  for (const button of [plus, u.send()]) expect(button.getAttribute('aria-label')).toBeTruthy()
  expect(getComputedStyle(u.send()!.querySelector('svg path')!).strokeWidth).toBe('2.5px')
  expect(u.send()!.querySelector('svg path')!.getAttribute('d')).toBe('m5 12 7-7 7 7')
  await shot('one')
  await setText(u.editor, '第一行<br>第二行<br>第三行')
  const stacked = u.snapshot()
  expect(topicControl.getBoundingClientRect().height).toBe(32)
  expect([...independentActions.querySelectorAll(':scope > button')]).toEqual([u.mic, u.send()])
  expect(stacked.height).toBe(118)
  expect(stacked.width).toBe(width - 56)
  expect(stacked.width).toBeGreaterThan(compact.width)
  await shot('three')
  await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')
  const expand = u.get('[data-phone-editor-toggle]')
  expect(expand.querySelector('svg path')!.getAttribute('d')).toBe('M15 3h6v6')
  expect(expand.querySelector('svg')!.getBoundingClientRect().width).toBe(20)
  expect(expand.getBoundingClientRect().left - u.input.getBoundingClientRect().left).toBeCloseTo(4, 0)
  expect(expand.getBoundingClientRect().bottom).toBeCloseTo(u.input.getBoundingClientRect().bottom - 4, 0)
  await page.elementLocator(expand).click()
  await until('same toggle expands the editor', () => expand.getAttribute('aria-expanded') === 'true')
  expect(u.get('[data-phone-editor-toggle]')).toBe(expand)
  expect(shownGlyph(expand).querySelector('path')!.getAttribute('d')).toBe('m14 10 7-7')
  expect(u.editor).toBe(u.get('[data-slot="composer-input"] [contenteditable]'))
  await shot('expanded')
  await page.elementLocator(expand).click()
  await until('the chat editor finishes collapsing', () => !root.querySelector('[data-phone-expanded]'))
  await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行<br>第五行<br>第六行')
  expect(u.snapshot().height).toBe(118)
  expect(topicControl.getBoundingClientRect().height).toBe(32)
  expect(u.input.scrollHeight).toBeGreaterThan(u.input.clientHeight)
  await shot('long')
  await setText(u.editor, one)
  expect(u.snapshot().height).toBe(48)
  await page.elementLocator(u.expression()).click()
  await expect.element(page.getByTestId('chat-composer-phone-panel')).toBeVisible()
  await shot('emoji')
})

it.each(variants)('$surface/$theme: the dedicated emoji action opens the existing picker and inserts without sending', async ({ surface, theme }) => {
  const { root, onAgentSend, onImSend, onImFiles } = await mount(surface, theme, true)
  const u = view(root)
  const name = surface + '-' + theme
  if (captureStage) await capture(name + '-emoji-before')
  // Deliberately capture the original group path as a comparison, while still expecting a dedicated button.
  if (captureStage === 'dev' && !u.expression()) {
    if (surface === 'im') {
      await page.getByTestId('chat-composer-attach-menu').click()
      await page.getByTestId('chat-composer-attach-expressions').click()
      await expect.element(page.getByRole('dialog')).toBeVisible()
      await capture(name + '-emoji-after')
    }
    expect(u.expression(), 'dedicated expression button is absent on dev').not.toBeNull()
    return
  }
  expect(u.expression().getAttribute('aria-expanded')).toBe('false')
  await page.elementLocator(u.expression()).click()
  expect(u.expression().getAttribute('aria-expanded')).toBe('true')
  // Every phone chat, an agent session too, draws the picker below its input.
  const picker = page.getByTestId('chat-composer-phone-panel').getByRole('region', { name: '表情与表情包', exact: true })
  await expect.element(picker).toBeVisible()
  await expect.element(picker).toHaveTextContent('所有表情')
  if (captureStage) {
    await until('real expression picker finished entering', () => {
      const sheet = picker.element()
      return !sheet.hasAttribute('data-starting-style') && sheet.getAnimations({ subtree: true }).every(anim => anim.playState === 'finished')
    })
    await capture(name + '-emoji-after')
  }
  await picker.getByRole('button', { name: '将「赞」加入草稿' }).first().click()
  expect(u.editor.textContent).toContain('👍')
  expect(onAgentSend).not.toHaveBeenCalled()
  expect(onImSend).not.toHaveBeenCalled()
  expect(onImFiles).not.toHaveBeenCalled()
})

it.each(['im', 'agent'] as const)('desktop/%s: leaves the original composer DOM and actions', async surface => {
  const { root } = await mount(surface, 'light', false)
  const u = view(root)
  const desktopSend = u.get<HTMLButtonElement>('button[aria-label="发送消息"]')
  expect(desktopSend).not.toBeNull()
  expect(root.querySelector('[data-phone-chat-actions], [data-phone-expressions], [data-phone-send]')).toBeNull()
  if (captureStage) {
    await capture('desktop-' + surface + '-empty')
    await page.screenshot({ element: u.get('[data-slot="composer"]'), path: '__screenshots__/phone-chat-actions/' + captureStage + '/desktop-' + surface + '-composer-empty.png' })
  }
  await setText(u.editor, one)
  expect(u.get('button[aria-label="发送消息"]')).toBe(desktopSend)
  if (captureStage) {
    await capture('desktop-' + surface + '-one')
    await page.screenshot({ element: u.get('[data-slot="composer"]'), path: '__screenshots__/phone-chat-actions/' + captureStage + '/desktop-' + surface + '-composer-one.png' })
  }
})

// A recent photo is ticked exactly while the session's draft holds the file it became: untick, the chip's ×, an edit
// (the edited image is still that photo), a fresh pick and the send all agree with the draft.
it('agent: a recent photo is ticked exactly while its file is in the draft', async () => {
  const read = vi.mocked(readRecentPhotoFile).mockImplementation(async () => new File(['recent photo bytes'], 'photo-1.png', { type: 'image/png' }))
  const { root, onAgentSend } = await mount('agent', 'light', true)
  const u = view(root)
  await page.elementLocator(u.attach()).click()
  const photo = () => document.querySelector<HTMLButtonElement>('.gg-phone-recent-photo')
  await until('the recent photo in the tray', () => !!photo())
  const chips = () => root.querySelectorAll('[data-slot="composer-attachment"]').length
  const ticked = (on: boolean, count: number, why: string) => until(why, () => photo()?.getAttribute('aria-pressed') === String(on) && chips() === count)
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'picked: ticked and in the draft')
  await page.elementLocator(photo()!).click(); await ticked(false, 0, 'unticked: out of the draft')
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'picked again')
  await page.elementLocator(root.querySelector<HTMLElement>('[data-slot="composer-attachment-remove"]')!).click()
  await ticked(false, 0, 'its chip removed: the tick goes with it')
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'picked once more, to edit')
  const opened = vi.fn<(item: ImageViewerItem) => void>()
  const unregister = registerImageViewerHost(({ items, index }) => opened(items[index]!))
  try {
    await page.elementLocator(root.querySelector<HTMLElement>('[data-slot="composer-attachment"]')!).click()
    await act(async () => { await opened.mock.lastCall![0].replace!(new File(['edited bytes'], 'edited.png', { type: 'image/png' }), '') })
  } finally { unregister() }
  await ticked(true, 1, 'edited: still ticked')
  await page.elementLocator(photo()!).click(); await ticked(false, 0, 'the edit taken back by its tile, with no original left behind')
  expect(read).toHaveBeenCalledTimes(3)
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'a fresh pick of the same photo')
  await until('the photo is uploaded and Send is ready', () => !!root.querySelector('[data-slot="composer-attachment"][data-state="done"]') && u.send()?.disabled === false)
  await page.elementLocator(u.send()).click()
  await vi.waitFor(() => expect(onAgentSend).toHaveBeenCalledOnce())
  await ticked(false, 0, 'sent: the draft and the tick are empty')
  expect(read).toHaveBeenCalledTimes(4)
  read.mockReset()
})

it('the independent send action sends accepted files or text once without removing the plus', async () => {
  const { root, onImSend, onImFiles } = await mount('im', 'light', true)
  const u = view(root)
  await setText(u.editor, '   ')
  expect(u.send()).toBeNull()
  expect(u.attach()).not.toBeNull()
  await putPhoto(root)
  await until('the accepted file enables send beside the plus', () => !!u.send()?.isConnected && !!u.attach())
  await page.elementLocator(u.send()).click()
  await vi.waitFor(() => expect(onImFiles).toHaveBeenCalledOnce())
  expect(onImSend).not.toHaveBeenCalled()
  await until('after send, the empty draft restores Attach', () => !!u.attach() && !u.send())
  await setText(u.editor, one)
  await until('text enables the same send beside the plus', () => !!u.send()?.isConnected && !!u.attach())
  await page.elementLocator(u.send()).click()
  await vi.waitFor(() => expect(onImSend).toHaveBeenCalledOnce())
  expect(onImSend.mock.calls[0]?.[0]).toBe(one)
  expect(onImFiles).toHaveBeenCalledOnce()
})


it.each([360, 390])('opens attachments beside Send without replacing or changing the draft at %i px', async width => {
  const { root, onImSend, onImFiles } = await mount('im', 'dark', true)
  await page.viewport(width, 844)
  const u = view(root)
  const attach = u.attach()
  await setText(u.editor, '第一行<br>第二行<br>第三行')
  const draft = u.editor.textContent
  await page.elementLocator(attach).click()
  await expect.element(page.getByTestId('chat-composer-attach-photos')).toBeVisible()
  expect(u.attach()).toBe(attach)
  expect(u.send()).not.toBeNull()
  expect(u.editor.textContent).toBe(draft)
  expect(onImSend).not.toHaveBeenCalled()
  expect(onImFiles).not.toHaveBeenCalled()
})

it.each([347, 390])('keeps one bottom gap when the safe area closes for the keyboard at %i px', async width => {
  const { root } = await mount('im', 'light', true)
  const u = view(root)
  const safeArea = (bottom: number) => cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom, left: 0, right: 0 } })
  // The chat's key row steps aside while the keyboard is up; the gap is then under the draft itself.
  const lowest = () => u.get('[data-phone-composer-controls]').hidden ? u.get('[data-slot="composer-bar"]') : u.get('[data-phone-composer-controls]')
  const bottomGap = () => root.querySelector('[data-phone-shell]')!.getBoundingClientRect().bottom - lowest().getBoundingClientRect().bottom
  try {
    await page.viewport(width, 844)
    await safeArea(24)
    await settle()
    expect(bottomGap()).toBe(32)
    await act(async () => { u.editor.focus(); window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: true })) })
    await safeArea(0)
    await page.viewport(width, 524)
    await settle()
    expect(u.get('[data-phone-composer-controls]').hidden).toBe(true)
    expect(bottomGap()).toBe(8)
  } finally {
    await safeArea(0)
    await act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: false })); u.editor.blur() })
  }
})

// @@@phone-keyboard-inset - The WebView keeps reporting the safe area under the keyboard, so the full-screen editor's key
// row drops it only where it reads how much the keyboard covers.
it('keeps the expanded editor\'s key row on the keyboard, not the safe area above it', async () => {
  const safeArea = (bottom: number) => cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom, left: 0, right: 0 } })
  try {
    const { root } = await mount('im', 'light', true)
    await page.viewport(390, 488)
    const u = view(root)
    await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')
    await safeArea(24)
    await page.elementLocator(u.get('[data-phone-editor-toggle]')).click()
    await until('the chat editor finishes expanding', () => !!root.querySelector('[data-phone-expanded]') && u.get('[data-slot="composer-bar"]').getAnimations().every(animation => animation.playState === 'finished'))
    const under = () => window.visualViewport!.height - u.get('[data-phone-composer-controls]').getBoundingClientRect().bottom
    await settle()
    expect(under()).toBe(32)
    setKeyboardInset(320)
    await settle()
    expect(under()).toBe(8)
  } finally {
    setKeyboardInset(null)
    await safeArea(0)
  }
})

it.each([
  { height: 707, bottom: 0, kind: 'group' },
  { height: 754, bottom: 23, kind: 'group' },
  { height: 754, bottom: 23, kind: 'topic' },
] as const)('C U13: keeps the Android $kind on the common 32px rail at 347×$height with $bottom px safe area', async ({ height, bottom, kind }) => {
  const pageRoot = document.documentElement
  pageRoot.setAttribute('data-native-android', '')
  const safeArea = (bottom: number) => cdp().send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom, left: 0, right: 0 } })
  try {
    const { root } = await mount('im', 'light', true, { width: 347, height, kind })
    const u = view(root)
    expect(root.querySelector('[data-phone-room-chat]')).not.toBeNull()
    const check = (bottom: number) => {
      const shell = u.get('[data-phone-shell]').getBoundingClientRect()
      const bar = u.get('[data-slot="composer-bar"]').getBoundingClientRect()
      const rail = u.get('.gg-phone-room-controls').getBoundingClientRect()
      const controls = u.get('[data-phone-composer-controls]').getBoundingClientRect()
      const icon = u.get('[data-phone-composer-controls] button svg').getBoundingClientRect()
      expect([rail.top - bar.bottom, rail.height, icon.height, icon.top - rail.top]).toEqual([0, 32, 24, 4])
      expect([controls.top, controls.bottom]).toEqual([rail.top, rail.bottom])
      expect(shell.bottom - rail.bottom).toBe(bottom)
    }
    await safeArea(bottom)
    await settle()
    expect([innerWidth, innerHeight]).toEqual([347, height])
    check(Math.max(8, bottom))
    await act(async () => { u.editor.focus(); window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: true })) })
    await page.viewport(347, height - 320)
    await settle()
    // The native shell reports the covered height (@@@phone-keyboard-inset); a browser never does. The WebView keeps
    // reporting the gesture safe area under the keyboard (WebView 145, API 37), so it stays set here.
    setKeyboardInset(320)
    // The chat puts its key row away while the keyboard is up: the draft itself rests on the keyboard.
    expect(u.get('[data-phone-composer-controls]').hidden).toBe(true)
    expect(u.get('[data-phone-shell]').getBoundingClientRect().bottom - u.get('[data-slot="composer-bar"]').getBoundingClientRect().bottom).toBe(0)
    setKeyboardInset(0)
    await act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: false })); u.editor.blur() })
    await page.viewport(347, height)
    await settle()
    check(Math.max(8, bottom))
  } finally {
    pageRoot.removeAttribute('data-native-android')
    await safeArea(0)
    await act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible: false })); (document.activeElement as HTMLElement | null)?.blur() })
  }
})

// Input keys stay inside the card. Conversation controls occupy their own row.
it.each((['im', 'agent'] as const).flatMap(surface => ['首页这版按你说的改', '首页这版按你说的改<br>其余的我自己定', '第一行<br>第二行<br>第三行'].map(draft => ({ surface, draft }))))('$surface: keeps only the mic and Send inside the draft for $draft', async ({ surface, draft }) => {
  const { root } = await mount(surface, 'light', true)
  await page.viewport(347, 704)
  const u = view(root)
  await setText(u.editor, draft)
  await until('the draft has its keys', () => !!u.send())
  const bar = u.get('[data-slot="composer-bar"]')
  await waitForEntranceSettled(bar, { subtree: true })
  const bottom = bar.getBoundingClientRect().bottom
  // A chat's expression and attach keys sit in the row under the card; an agent session keeps them in the card.
  if (surface === 'im') for (const key of [u.expression(), u.attach()]) expect(key.getBoundingClientRect().top).toBe(bottom)
  // In the middle of the one-line 48px capsule, or 4px off the card's bottom edge under more lines.
  for (const key of [u.mic, u.send()!, ...(surface === 'agent' ? [u.expression(), u.attach()] : [])]) expect(bottom - key.getBoundingClientRect().bottom).toBe(draft.includes('<br>') ? 4 : 8)
})

it.each(['im', 'agent'] as const)('%s: ends the one-line field where its keys begin', async surface => {
  const { root } = await mount(surface, 'light', true)
  await page.viewport(347, 704)
  const u = view(root)
  await setText(u.editor, '好的')
  await until('the draft has its keys', () => !!u.send())
  await waitForEntranceSettled(u.get('[data-slot="composer-bar"]'), { subtree: true })
  expect(u.input.getBoundingClientRect().right).toBe((surface === 'agent' ? u.expression() : u.mic).getBoundingClientRect().left)
  await setText(u.editor, '第一行<br>第二行')
  expect(u.input.getBoundingClientRect().right).toBe(u.get('[data-slot="composer-bar"]').getBoundingClientRect().right)
})

it.each([
  { surface: 'im', phone: true }, { surface: 'agent', phone: true }, { surface: 'agent', phone: false },
] as const)('$surface/phone=$phone: a denied microphone is struck through its middle and keeps its touch area', async ({ surface, phone }) => {
  const { root } = await mount(surface, 'light', phone)
  const { mic } = view(root)
  mic.toggleAttribute('data-denied', true)
  const slash = getComputedStyle(mic, '::before')
  const box = mic.getBoundingClientRect()
  const icon = mic.querySelector('svg')!.getBoundingClientRect()
  expect([slash.width, slash.height]).toEqual(['20px', '1px'])
  // The desktop icon alone sits 1px lower than its button's middle.
  expect(box.left + mic.clientLeft + parseFloat(slash.left) + 10).toBeCloseTo(icon.left + icon.width / 2, 1)
  expect(Math.abs(box.top + mic.clientTop + parseFloat(slash.top) + 0.5 - icon.top - icon.height / 2)).toBeLessThanOrEqual(1)
  if (!phone) return
  expect(mic.contains(document.elementFromPoint(box.left + box.width / 2, box.top - 4))).toBe(true)
  expect(mic.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom + 4))).toBe(true)
  expect(getComputedStyle(mic, '::after').transform).toBe('none')
})

// The agent conversation hangs its edge fade on the bar's ::after; the one-line decision must not read that box.
it.each(['im', 'agent'] as const)('%s: a line too wide beside the keys but not under them settles in two rows and shows all of it', async surface => {
  const { root } = await mount(surface, 'light', true)
  await page.viewport(347, 704)
  const u = view(root)
  const composer = u.get('[data-slot="composer"]')
  await setText(u.editor, '好的，就按这个方向继续往下做吧')
  await until('the draft has its keys', () => !!u.send())
  await until('two rows', () => composer.hasAttribute('data-phone-multiline'))
  for (let frame = 0; frame < 20; frame++) {
    await new Promise(requestAnimationFrame)
    expect(composer.hasAttribute('data-phone-multiline')).toBe(true)
  }
  expect(u.editor.firstElementChild!.getBoundingClientRect().height).toBeLessThan(2 * Number.parseFloat(getComputedStyle(u.editor).lineHeight))
  expect(u.input.scrollHeight).toBeLessThanOrEqual(u.input.clientHeight + 1)
})

it('slides Send in from the right edge of the keys, cut off there until it has its room', async () => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(347, 704)
  const u = view(root)
  const still = document.head.appendChild(document.createElement('style'))
  still.textContent = ':is([data-phone-send], [data-phone-send-leaving]) { animation-play-state: paused !important }'
  const halfway = (key: HTMLElement) => {
    for (const motion of key.getAnimations()) motion.currentTime = 40
    const keys = u.get('[data-slot="composer-phone-chat-tools"]').getBoundingClientRect(), box = key.getBoundingClientRect()
    const cut = parseFloat(getComputedStyle(key).clipPath.split(' ')[1])
    expect(box.left, 'it starts where the key before it ends').toBeCloseTo(key.previousElementSibling!.getBoundingClientRect().right, 1)
    expect(cut, 'part of it is still cut off').toBeGreaterThan(1)
    expect(cut).toBeLessThan(box.width - 1)
    expect(box.right - cut, 'it is cut at the edge of the keys').toBeCloseTo(keys.right, 1)
  }
  try {
    await setText(u.editor, '好的')
    await until('Send is on its way in', () => !!u.send())
    halfway(u.send()!)
    for (const motion of u.send()!.getAnimations()) motion.finish()
    await until('Send has settled', () => !root.querySelector('[data-phone-send-motion]'))
    await setText(u.editor, '')
    await until('Send is on its way out', () => !!root.querySelector('[data-phone-send-leaving]'))
    halfway(u.get('[data-phone-send-leaving]'))
  } finally { still.remove() }
})

it('turns the card round where it is when a row leaves while the card is still growing for it', async () => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(347, 704)
  const u = view(root)
  await setText(u.editor, '好的')
  await until('the draft has its keys', () => !!u.send())
  const bar = u.get('[data-slot="composer-bar"]')
  const height = () => bar.getBoundingClientRect().height
  await waitForEntranceSettled(bar, { subtree: true })
  await settle()
  expect(height()).toBe(48)
  // Both motions are held near standstill, so how fast this machine draws says nothing here.
  const motions: Animation[] = []
  const animate = vi.spyOn(bar, 'animate').mockImplementation((...how) => {
    const motion = Element.prototype.animate.apply(bar, how)
    motion.playbackRate = 0.001
    motions.push(motion)
    return motion
  })
  // A host row of the toolbar, whose own wrappers have no box on a phone.
  const row = Object.assign(document.createElement('div'), { style: 'height: 28px' })
  u.get('[data-slot="composer-actions-end"]').prepend(row)
  await until('the card grows', () => motions.length === 1)
  motions[0].currentTime = 40
  const left = height()
  expect(left).toBeGreaterThan(50)
  expect(left).toBeLessThan(74)
  row.remove()
  await until('the card turns round', () => motions.length === 2)
  animate.mockRestore()
  expect(parseFloat(String((motions[1].effect as KeyframeEffect).getKeyframes()[0].height))).toBeCloseTo(left, 0)
  expect(height()).toBeCloseTo(left, 0)
  await motions[0].finished
  motions[1].finish()
  expect(height()).toBe(48)
})

it.each([347, 390])('keeps the last three draft lines visible with the signed scroll fade at %s px', async width => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(width, 704)
  const u = view(root)
  await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行<br>第五行<br>第六行')
  await act(async () => { u.editor.editor.commands.focus('end') })
  await until('the caret scrolls the phone draft', () => u.input.scrollTop > 0)
  expect(u.input.getBoundingClientRect().height).toBe(118)
  expect(getComputedStyle(u.input).paddingTop).toBe('8px')
  expect(getComputedStyle(u.input).borderTopWidth).toBe('0px')
  await until('scrolled text receives the signed fade', () => u.input.hasAttribute('data-phone-editor-scrolled'))
  expect(getComputedStyle(u.input).maskImage).toContain('16px')
  const caret = window.getSelection()!.getRangeAt(0).getBoundingClientRect()
  expect(caret.bottom).toBeLessThanOrEqual(u.input.getBoundingClientRect().bottom - 36)
  await act(async () => { u.input.scrollTop = 0; u.input.dispatchEvent(new Event('scroll')) })
  expect(u.input.hasAttribute('data-phone-editor-scrolled')).toBe(false)
  expect(getComputedStyle(u.input).maskImage).toBe('linear-gradient(rgba(0, 0, 0, 0), rgb(0, 0, 0) 0px, rgb(0, 0, 0) calc(100% - 38px), rgba(0, 0, 0, 0) calc(100% - 38px))')
})

it.each([{ width: 347, theme: 'light' as const }, { width: 390, theme: 'light' as const }, { width: 347, theme: 'dark' as const }, { width: 390, theme: 'dark' as const }])('expands only the chat draft over the full App viewport at $width/$theme', async ({ width, theme }) => {
  const { root } = await mount('im', theme, true)
  await page.viewport(width, 488)
  const u = view(root)
  await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')
  await act(async () => { u.editor.editor.commands.focus('end') })
  const editor = u.editor
  const draft = editor.textContent
  const toggle = u.get('[data-phone-editor-toggle]')
  const toggleX = toggle.getBoundingClientRect().x
  const compactMicBottom = u.mic.getBoundingClientRect().bottom
  const compact = u.input.getBoundingClientRect()
  await page.elementLocator(toggle).click()
  await until('the chat editor finishes expanding', () => toggle.getAttribute('aria-expanded') === 'true' && u.get('[data-slot="composer-bar"]').getAnimations().every(animation => animation.playState === 'finished'))
  const bar = u.get('[data-slot="composer-bar"]')
  expect(bar.getBoundingClientRect().y).toBe(window.visualViewport!.offsetTop)
  expect(bar.getBoundingClientRect().height).toBe(window.visualViewport!.height)
  expect(bar.getBoundingClientRect().width).toBe(width)
  expect(getComputedStyle(bar).borderRadius).toBe('0px')
  expect(editor.getBoundingClientRect().left).toBe(28)
  expect(toggle.getBoundingClientRect().x).toBe(toggleX)
  expect(u.mic.getBoundingClientRect().bottom).toBe(compactMicBottom)
  expect(u.send().getBoundingClientRect().right).toBe(width - 16)
  expect(u.get('[data-slot="composer-input"] [contenteditable]')).toBe(editor)
  expect(editor.textContent).toBe(draft)
  await page.elementLocator(toggle).click()
  await until('the chat editor finishes collapsing', () => !root.querySelector('[data-phone-expanded]'))
  expect(u.get('[data-phone-editor-toggle]')).toBe(toggle)
  expect(editor.textContent).toBe(draft)
  expect(u.input.getBoundingClientRect().height).toBe(compact.height)
  expect(u.input.getBoundingClientRect().left).toBe(compact.left)
})

it('keeps the native status safe area outside expanded App editing', async () => {
  const { root } = await mount('im', 'light', true)
  const native = cdp() as unknown as { send(method: string, params: object): Promise<unknown> }
  try {
    await native.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 36, bottom: 0, left: 0, right: 0 } })
    await page.viewport(390, 524)
    const u = view(root)
    await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')
    await page.elementLocator(u.get('[data-phone-editor-toggle]')).click()
    await until('expanded viewport settled', () => u.get('[data-slot="composer-bar"]').getAnimations().every(animation => animation.playState === 'finished'))
    const bar = u.get('[data-slot="composer-bar"]').getBoundingClientRect()
    expect(bar.top).toBe(36)
    expect(bar.height).toBe(488)
    expect(bar.bottom).toBe(window.visualViewport!.height)
  } finally {
    await native.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom: 0, left: 0, right: 0 } })
  }
})

it.each(['light', 'dark'] as const)('paints a true 32px send circle without changing its signed hitbox in %s', async theme => {
  const { root, onImSend } = await mount('im', theme, true)
  const u = view(root)
  await setText(u.editor, one)
  const send = u.send()
  expect(send.getBoundingClientRect().width).toBe(36)
  expect(send.getBoundingClientRect().height).toBe(32)
  const face = getComputedStyle(send, '::before')
  expect(face.content).toBe('""')
  expect(face.width).toBe('32px')
  expect(face.height).toBe('32px')
  expect(face.borderRadius).toBe('50%')
  expect(face.pointerEvents).toBe('none')
  // The real rectangular target still accepts its original left edge, outside the painted circle.
  await page.elementLocator(send).click({ position: { x: 1, y: 16 } })
  await vi.waitFor(() => expect(onImSend).toHaveBeenCalledOnce())
  expect(onImSend.mock.calls[0]?.[0]).toBe(one)
  expect(u.attach()).not.toBeNull()
})


it.each([
  { width: 347, theme: 'light' as const }, { width: 390, theme: 'light' as const },
  { width: 347, theme: 'dark' as const }, { width: 390, theme: 'dark' as const },
])('keeps the signed in-flow action rows on the picker surface at $width/$theme', async ({ width, theme }) => {
  const { root } = await mount('im', theme, true)
  await page.viewport(width, 704)
  const u = view(root)
  await page.elementLocator(u.expression()).click()
  await until('in-flow expression footer', () => !!root.querySelector('[data-phone-flow-expression-tabs] [data-expression-footer]'))
  await waitForEntranceSettled(u.get('.gg-phone-composer-panel'))
  const footer = u.get('[data-phone-flow-expression-tabs] [data-expression-footer]')
  const panelBackground = () => getComputedStyle(u.get('[data-testid="chat-composer-phone-panel"]')).backgroundColor
  expect(getComputedStyle(footer).backgroundColor).toBe(panelBackground())
  expect(footer.getBoundingClientRect().left).toBe(0)
  expect(footer.getBoundingClientRect().width).toBe(width)
  expect(footer.getBoundingClientRect().height).toBe(49)
  const emoji = footer.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!
  expect(emoji.getBoundingClientRect().width).toBe(40)
  expect(emoji.getBoundingClientRect().height).toBe(32)
  expect(emoji.querySelector('svg circle')?.getAttribute('r')).toBe('10')
  expect(footer.querySelectorAll('[role="tab"]')[1].querySelector('svg path')?.getAttribute('d')).toContain('M19 14c1.5-1.5')
  const keyboardIcon = shownGlyph(u.expression())
  expect(keyboardIcon.querySelector('rect')?.getAttribute('width')).toBe('20')
  expect(keyboardIcon.querySelector('rect')?.getAttribute('height')).toBe('16')
  expect(getComputedStyle(keyboardIcon).strokeWidth).toBe('1.75px')
  expect(root.querySelector('[data-slot="composer-input"] [contenteditable]')).toBe(u.editor)
  await page.elementLocator(u.expression()).click()
  await until('return to original editor', () => !root.querySelector('[data-testid="chat-composer-phone-panel"]'))
  expect(document.activeElement).toBe(u.editor)
  await page.elementLocator(u.attach()).click()
  await until('the attachments in the same tray', () => !!root.querySelector('[data-testid="chat-composer-phone-panel"] [data-testid="chat-composer-attach-panel"]'))
  await waitForEntranceSettled(u.get('.gg-phone-composer-panel'))
  expect(u.get('[data-testid="chat-composer-phone-panel"]').getBoundingClientRect().width).toBe(width)
  const photos = page.getByTestId('chat-composer-attach-photos').element()
  const { x, y, width: hitWidth, height: hitHeight } = photos.getBoundingClientRect()
  expect(photos.contains(document.elementFromPoint(x + hitWidth / 2, y + hitHeight / 2))).toBe(true)
})

// A picker takes the keyboard's place from the key row only where that row stays up with the keyboard: an agent's
// composer (a chat puts the row away while the keyboard is up, phone-chat-action-slot 'a chat's only without the keyboard').
it.each([
  { width: 347, ime: 'first' }, { width: 390, ime: 'first' },
  { width: 375, ime: 'late' }, { width: 375, ime: 'absent' },
])('keeps the controls in place when either picker replaces the keyboard at $width px (IME $ime)', async ({ width, ime }) => {
  const { root } = await mount('agent', 'light', true)
  const native = cdp()
  const safeArea = (bottom: number) => native.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, bottom, left: 0, right: 0 } })
  const keyboard = async (visible: boolean) => {
    if (ime !== 'absent') await act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible })) })
  }
  try {
    await page.viewport(width, 808)
    await safeArea(24)
    const u = view(root)
    await settle()
    await act(async () => { u.editor.focus() })
    await keyboard(true)
    await page.viewport(width, 488)
    await safeArea(0)
    await until('actual App keyboard viewport', () => root.querySelector('.gg-phone-viewport-shell')!.getBoundingClientRect().height === 488)
    const top = () => u.input.getBoundingClientRect().top
    const keyboardTop = top()
    const panel = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
    await page.elementLocator(u.expression()).click()
    await until('picker mounted under the native keyboard', () => !!panel())
    expect(top()).toBeGreaterThanOrEqual(keyboardTop)
    expect(top()).toBeLessThanOrEqual(keyboardTop + 40)
    await keyboard(false)
    await page.viewport(width, 808)
    await safeArea(24)
    await until('measured picker fills the released 320px keyboard slot', () => panel()?.getBoundingClientRect().height === 320)
    const controls = u.get('[data-phone-composer-controls]')
    expect(controls.getBoundingClientRect().height).toBe(32)
    // A session's picker meets its key row; the 8px above a picker is the chat dock's (phone-chat-dock.css).
    expect(panel()!.getBoundingClientRect().top - controls.getBoundingClientRect().bottom).toBe(0)
    expect(top()).toBe(keyboardTop)
    await page.elementLocator(u.attach()).click()
    await until('attachment content replaces the emoji content', () => !!panel()?.querySelector('[data-testid="chat-composer-attach-panel"]'))
    expect(top()).toBe(keyboardTop)
    await page.elementLocator(u.attach()).click()
    await until('original editor regains focus', () => document.activeElement === u.editor)
    if (ime === 'first') await keyboard(true)
    await page.viewport(width, 488)
    await safeArea(0)
    await until('the shell already lost the keyboard height', () => root.querySelector('.gg-phone-viewport-shell')!.getBoundingClientRect().height === 488)
    expect(top(), 'the tray must not reserve the same 320px again before the IME event').toBeGreaterThanOrEqual(keyboardTop)
    if (ime === 'late') await keyboard(true)
    await until('keyboard owns the slot again', () => !panel() && controls.getBoundingClientRect().height === 32)
    expect(top()).toBe(keyboardTop)
    expect(root.querySelector('[contenteditable]')).toBe(u.editor)
  } finally {
    await safeArea(0)
    await keyboard(false)
  }
})

it.each([
  { route: 'expressions', keyboard: 287 },
  { route: 'expressions', keyboard: 296 },
  { route: 'editor', keyboard: 296 },
])('holds the tray until the first $keyboard px keyboard resize via $route', async ({ route, keyboard }) => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(375, 808)
  const u = view(root)
  const key = u.expression()
  const panel = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  await page.elementLocator(key).click()
  await until('the unmeasured tray fills its slot', () => panel()?.getBoundingClientRect().height === 296)
  const top = u.input.getBoundingClientRect().top

  // The first native keyboard observation may arrive after the WebView has already shrunk.
  await page.elementLocator(route === 'editor' ? u.editor : key).click()
  await until('the original editor has focus', () => document.activeElement === u.editor)
  expect(panel()?.inert, 'a falling tray would still occupy space above the IME').toBe(false)
  await page.viewport(375, 808 - keyboard)
  await until('the phone shell has resized', () => u.get('.gg-phone-viewport-shell').getBoundingClientRect().height === 808 - keyboard)
  expect(panel(), 'no strip of the estimated tray remains above a shorter keyboard').toBeNull()
  expect(u.input.getBoundingClientRect().top).toBe(top + 296 - keyboard)
})

it.each(['unknown', 'hidden'])('cancels a timed-out tray fall in the first resized frame of a late keyboard (IME %s)', async ime => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(375, 808)
  const u = view(root)
  const panel = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  const keyboard = (visible: boolean) => act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible })) })
  if (ime === 'hidden') await keyboard(false)
  await page.elementLocator(u.expression()).click()
  // Its real height, ❌ offsetHeight: rounded, that says 296 a moment before the tray is up, and the editor is still on its way.
  await until('full expression tray before the late keyboard', () => panel()?.getBoundingClientRect().height === 296)
  const top = u.input.getBoundingClientRect().top
  await page.elementLocator(u.expression()).click()
  await until('the no-resize timeout starts the fall', () => panel()?.dataset.phonePanelMotion === 'falls')
  const tray = panel()!
  const [fall] = tray.getAnimations()
  fall.pause()
  fall.currentTime = 50
  expect(tray.offsetHeight).toBeGreaterThan(0)
  expect(tray.offsetHeight).toBeLessThan(296)
  expect(document.activeElement).toBe(u.editor)

  await page.viewport(375, 521)
  await until('the late keyboard has resized the shell', () => u.get('.gg-phone-viewport-shell').offsetHeight === 521)
  expect.soft(u.input.getBoundingClientRect().top).toBe(top + 296 - 287)
  expect.soft(panel() === null, 'the keyboard takes the slot even during a fall').toBe(true)
  if (ime === 'hidden') {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    await keyboard(true)
  }
  expect(panel()).toBeNull()
})

// A picker takes the keyboard's place from the key row only where that row stays up with the keyboard: an agent's
// composer (a chat puts the row away while the keyboard is up, phone-chat-action-slot 'a chat's only without the keyboard').
it.each([
  { start: 'first', insets: [24] },
  { start: 'first', insets: [128] },
  { start: 'measured', insets: [128] },
  { start: 'timeout', insets: [128] },
  { start: 'measured', insets: [287, 128] },
  { start: 'editor', insets: [128] },
  { start: 'shorter', insets: [287] },
])('never reuses an interrupted keyboard height for the expression tray ($start, insets $insets)', async ({ start, insets }) => {
  const { root } = await mount('agent', 'light', true)
  await page.viewport(375, 808)
  const u = view(root)
  const keyboard = (visible: boolean) => act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible })) })
  const panel = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  const resize = async (inset: number) => {
    await page.viewport(375, 808 - inset)
    await until(`the shell reflects ${inset}px`, () => u.get('.gg-phone-viewport-shell').offsetHeight === 808 - inset)
    await new Promise<void>(resolve => realFrame(() => resolve()))
  }
  const known = start !== 'first'
  const direct = start === 'editor' || start === 'shorter'
  const expected = known ? 287 : 296
  const openKeyboard = async () => {
    await act(async () => { u.editor.focus() })
    await keyboard(true)
  }
  await keyboard(false)
  if (known) {
    await openKeyboard()
    await resize(start === 'shorter' ? 320 : 287)
  }
  if (start === 'shorter') {
    await keyboard(false)
    await resize(0)
    await act(async () => { u.editor.blur() })
    await openKeyboard()
  }
  if (!direct) {
    await page.elementLocator(u.expression()).click()
    if (known) {
      await keyboard(false)
      await resize(0)
    }
    await until('full expression tray before the interruption', () => panel()?.offsetHeight === expected)
  }
  // Drive the handoff deadline independently of viewport RPC and frame scheduling on the runner.
  // A released tray learns a keyboard that stays up for two frames. The timeout case dismisses this keyboard
  // before then, so its frames wait for the test rather than for the runner's speed.
  if (!direct) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', ...(start === 'timeout' ? ['requestAnimationFrame', 'cancelAnimationFrame'] as const : [])] })
  try {
    if (!direct) {
      await page.elementLocator(u.expression()).click()
      await keyboard(true)
    }
    for (const inset of insets) await resize(inset)
    if (start === 'timeout') {
      expect(panel()?.offsetHeight).toBe(287 - 128)
      await act(async () => { await vi.advanceTimersByTimeAsync(701) })
      expect(panel()).toBeNull()
      await keyboard(false)
    } else if (insets.length > 1) {
      // The keyboard already reached its full height and is receding when the tray releases it.
      await act(async () => { await vi.advanceTimersByTimeAsync(701) })
      await act(settle)
    }
  } finally {
    if (!direct) vi.useRealTimers()
  }
  await keyboard(false)
  await resize(0)
  await until('the interrupted keyboard has gone', () => !panel())

  const key = u.expression()
  await page.elementLocator(key).click()
  await until('the requested tray opens', () => key.getAttribute('aria-expanded') === 'true' && !!panel())
  await waitForEntranceSettled(panel()!)
  expect.soft(panel()!.offsetHeight, key.dataset.testid).toBe(expected)
})

// A picker takes the keyboard's place from the key row only where that row stays up with the keyboard: an agent's
// composer (a chat puts the row away while the keyboard is up, phone-chat-action-slot 'a chat's only without the keyboard').
it.each(['opening', 'closing'])('uses an interrupted native %s inset for layout only', async direction => {
  const { root } = await mount('agent', 'light', true, { width: 375, height: 808 })
  const u = view(root)
  const platform = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
  const panel = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  const report = (inset: number, phase: 'target' | 'settled' | 'interrupted') => act(async () => {
    window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), {
      visible: inset > 0, inset, phase, duration: phase === 'target' ? 250 : 0, easing: 'linear',
    }))
  })
  try {
    await act(async () => { u.editor.focus() })
    await report(287, 'settled')
    if (direction === 'opening') {
      await page.elementLocator(u.expression()).click()
      await report(0, 'settled')
      await until('the measured tray opens', () => panel()?.offsetHeight === 287)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await page.elementLocator(u.expression()).click()
      await report(287, 'target')
    } else {
      await report(0, 'target')
    }
    await report(128, 'interrupted')
    expect(u.get('.gg-phone-viewport-shell').offsetHeight).toBe(808 - 128)
    if (direction === 'opening') {
      await act(async () => { await vi.advanceTimersByTimeAsync(701) })
      await act(settle)
      vi.useRealTimers()
    }
    await report(0, 'settled')
    await page.elementLocator(u.expression()).click()
    await until('the tray opens again', () => !!panel())
    await waitForEntranceSettled(panel()!)
    expect(panel()!.offsetHeight).toBe(287)
  } finally {
    vi.useRealTimers()
    platform.mockRestore()
  }
})

// A picker takes the keyboard's place from the key row only where that row stays up with the keyboard: an agent's
// composer (a chat puts the row away while the keyboard is up, phone-chat-action-slot 'a chat's only without the keyboard').
it.each(['settled', 'interrupted'])('learns the shorter keyboard after a %s tray handoff', async kind => {
  const { root } = await mount('agent', 'light', true)
  await page.viewport(375, 808)
  const u = view(root)
  const keyboard = (visible: boolean) => act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible })) })
  const panel = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  const resize = async (height: number) => {
    await page.viewport(375, height)
    await until('shell has resized', () => u.get('.gg-phone-viewport-shell').offsetHeight === height)
  }
  await act(async () => { u.editor.focus() })
  await keyboard(true)
  await resize(488)
  await page.elementLocator(u.expression()).click()
  await keyboard(false)
  await resize(808)
  await until('measured tray', () => panel()?.offsetHeight === 320)
  // A released tray learns the keyboard that is still up two frames after the handoff's deadline. The deadline and
  // those frames wait for the test, so this keyboard is dismissed only once they have passed, on any runner.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  try {
    await page.elementLocator(u.expression()).click()
    await keyboard(true)
    if (kind === 'interrupted') {
      await resize(680)
      await keyboard(false)
      await resize(808)
      await until('interrupted transfer closed', () => !panel())
      expect(document.activeElement).toBe(u.editor)
      await page.elementLocator(u.editor).click()
      await keyboard(true)
    }
    await resize(521)
    if (kind === 'settled') {
      await act(async () => { await vi.advanceTimersByTimeAsync(701) })
      await act(async () => { vi.advanceTimersToNextFrame(); vi.advanceTimersToNextFrame() })
    }
    await until('keyboard holds the slot', () => !panel())
  } finally {
    vi.useRealTimers()
  }
  await keyboard(false)
  await resize(808)
  const key = u.expression()
  await page.elementLocator(key).click()
  await until('picker reopened', () => key.getAttribute('aria-expanded') === 'true' && !!panel())
  await waitForEntranceSettled(panel()!)
  expect(panel()!.offsetHeight).toBe(287)
  await page.elementLocator(u.expression()).click()
  await keyboard(true)
  await resize(521)
  expect(panel(), 'the second return leaves no strip').toBeNull()
})

it('C F40 motion: the picker rises below the session row on the measured viewport', async () => {
  const { root } = await mount('im', 'light', true, { width: 348, height: 694 })
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  const u = view(root)
  const row = u.get('[data-phone-composer-controls]')
  const panel = () => root.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  const top = () => u.input.getBoundingClientRect().top
  const home = top()
  expect(row.getBoundingClientRect().height).toBe(32)
  await capture('C-F40-motion-00-closed-348x694')

  const track = async (name: string, trigger: () => void, start: number, end: number) => {
    // Pause in the same turn as the commit, before a busy runner can finish and unmount the falling tray.
    act(trigger)
    const tray = panel()!
    const move = tray.getAnimations()[0]
    expect(move).toBeDefined()
    move.pause()
    expect(Number(move.effect!.getTiming().duration)).toBe(250)
    const samples: number[] = []
    for (const time of [0, 125, 249.9]) {
      move.currentTime = time
      const size = tray.getBoundingClientRect().height
      samples.push(size)
      expect(row.getBoundingClientRect().height).toBe(32)
      expect(top() + size).toBeCloseTo(home, 0)
      await capture(`C-F40-motion-${name}-${Math.round(time)}ms-348x694`)
    }
    expect(samples[0]).toBeCloseTo(start, 0)
    expect(samples[2]).toBeCloseTo(end, 0)
    expect(samples[1]).toBeGreaterThan(Math.min(start, end))
    expect(samples[1]).toBeLessThan(Math.max(start, end))
    move.finish()
  }
  await track('01-open', () => u.expression().click(), 0, 296)
  await until('emoji tray reached its final height', () => panel()?.getBoundingClientRect().height === 296)
  await track('02-close', pressBack, 296, 0)
  await until('the row stays visible through the final frame', () => !panel() && row.getBoundingClientRect().height === 32)
  expect(top()).toBeCloseTo(home, 0)
  await capture('C-F40-motion-03-closed-348x694')
})

it('opens attachments in the keyboard\'s place and returns with Android Back', async () => {
  const { root } = await mount('im', 'light', true)
  const u = view(root)
  const top = u.input.getBoundingClientRect().top
  await page.elementLocator(u.attach()).click()
  const attachments = page.getByTestId('chat-composer-attach-panel')
  await expect.element(attachments).toBeVisible()
  const tray = u.get('.gg-phone-composer-panel')
  expect(tray.contains(attachments.element())).toBe(true)
  await waitForEntranceSettled(tray)
  expect(u.input.getBoundingClientRect().top, 'the tray takes space below the composer, like the keyboard').toBeLessThan(top)
  await act(async () => { pressBack() })
  await expect.element(attachments).not.toBeInTheDocument()
  await until('the tray has fallen', () => !root.querySelector('.gg-phone-composer-panel'))
  expect(u.input.getBoundingClientRect().top).toBe(top)
})

it.each(['light', 'dark'] as const)('keeps the signed image removal contrast and target in %s', async theme => {
  const { root } = await mount('im', theme, true)
  await putPhoto(root)
  const remove = root.querySelector<HTMLButtonElement>('[data-slot="composer-attachment-remove"]')!
  expect(remove.getBoundingClientRect().width).toBe(20)
  expect(remove.getBoundingClientRect().height).toBe(20)
  expect(getComputedStyle(remove).backgroundColor).toBe('color(srgb 0 0 0 / 0.56)')
  expect(getComputedStyle(remove).color).toBe('rgb(255, 255, 255)')
  expect(getComputedStyle(remove.querySelector('svg path')!).strokeWidth).toBe('2.5px')
  await page.elementLocator(remove).click()
  await until('only the selected attachment is removed', () => !root.querySelector('[data-slot="composer-attachment"]'))
  expect(root.querySelector('[data-slot="composer-input"] [contenteditable]')).not.toBeNull()
})

// The input area plus the keyboard stays within 5/9 of the screen: a chat puts its key row away while the native keyboard
// is up, and the row comes back as the keyboard goes, with the same editor, draft and caret.
it('a chat puts its key row away while the keyboard is up and brings it back with the draft as it was', async () => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(375, 808)
  const u = view(root)
  const row = u.get('[data-phone-composer-controls]')
  const keyboard = (visible: boolean) => act(async () => { window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible })) })
  await setText(u.editor, '第一行<br>第二行')
  await act(async () => { u.editor.editor.commands.focus('end') })
  await until('the caret is in the draft', () => u.editor.contains(window.getSelection()?.anchorNode ?? null))
  const editor = u.editor
  const draft = editor.textContent
  const caret = () => { const range = window.getSelection()!.getRangeAt(0); return [range.startContainer, range.startOffset] }
  const at = caret()
  try {
    expect(row.getBoundingClientRect().height).toBe(32)
    await keyboard(true)
    await until('the key row steps aside for the keyboard', () => row.hidden === true)
    expect(row.getBoundingClientRect().height).toBe(0)
    await keyboard(false)
    await until('the key row is back with the keyboard gone', () => !row.hidden)
    expect(row.getBoundingClientRect().height).toBe(32)
    expect(u.get('[data-slot="composer-input"] [contenteditable]')).toBe(editor)
    expect(editor.textContent).toBe(draft)
    expect(caret()).toEqual(at)
  } finally {
    await keyboard(false)
  }
})

const phones = (['im', 'agent'] as const).flatMap(surface => [320, 375].map(width => ({ surface, width })))
// An agent's session controls stay under the card while the keyboard is up; a chat puts its key row away until it goes.
it.each(phones)('$surface: keeps session controls below a full-width card, a chat\'s only without the keyboard, at $width px', async ({ surface, width }) => {
  const { root } = await mount(surface, 'light', true)
  const u = view(root)
  const topics = u.get('[data-testid="phone-room-topics"]')
  const agents = u.get('[data-testid="phone-room-agents"]')
  const permission = u.get<HTMLButtonElement>('.gg-composer-permission-trigger')
  const work = () => u.get('[data-testid="agent-watch-create-model-device"]')
  const keyboard = (visible: boolean) => window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'), { visible }))
  try {
    for (const raised of [false, true]) {
      if (raised) {
        await act(async () => { u.editor.focus(); keyboard(true) })
        await setText(u.editor, 'Ready to send?')
      }
      const height = raised ? 444 : 720
      await page.viewport(width, height)
      await until('phone shell tracks the keyboard', () => u.get('[data-phone-shell]').getBoundingClientRect().height === height)
      await waitForEntranceSettled(u.get('[data-slot="composer"]'), { subtree: true })
      const bar = u.get('[data-slot="composer-bar"]').getBoundingClientRect()
      const away = surface === 'im' && raised
      expect(u.get('[data-phone-composer-controls]').hidden).toBe(away)
      const row = u.get('[data-phone-composer-controls]').getBoundingClientRect()
      expect(bar.width).toBe(width - 24)
      if (away) expect(bar.bottom).toBe(height - 8)
      else {
        expect(row.height).toBe(32)
        expect(row.top).toBe(bar.bottom)
        expect(row.bottom).toBe(height - 8)
      }
      expect(u.editor.getBoundingClientRect().left).toBe(bar.left + (surface === 'agent' ? 44 : 16))
      // An agent session keeps Send in place, off, while there is nothing to send.
      const keys = [u.mic, ...(raised || surface === 'agent' ? [u.send()!] : [])]
      expect([...u.get('[data-slot="composer-phone-chat-tools"]').querySelectorAll(':scope > button')]).toEqual(keys)
      let edge = bar.left
      for (const button of keys) {
        const box = button.getBoundingClientRect()
        expect(box.width).toBe(36)
        expect(box.height).toBe(32)
        expect(box.bottom).toBe(bar.bottom - 8)
        expect(box.left).toBeGreaterThanOrEqual(edge)
        edge = box.right
      }
      expect(edge).toBe(bar.right - 4)
      const actions = away ? [] : surface === 'im' ? [topics, agents, u.expression(), u.attach()] : [work()]
      const gap = (row.width - 44 * actions.length) / (actions.length + 1)
      for (const [index, button] of actions.entries()) {
        const box = button.getBoundingClientRect()
        expect(box.left).toBeCloseTo(row.left + gap * (index + 1) + 44 * index, 1)
        expect([box.width, box.height, box.top]).toEqual([44, 32, row.top])
        const icon = button.querySelector('svg')!.getBoundingClientRect()
        expect([icon.width, icon.height, icon.top - row.top]).toEqual(button === u.attach() ? [28, 28, 2] : [24, 24, 4])
        expect(button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))).toBe(true)
      }
      if (surface === 'agent') expect(permission.checkVisibility()).toBe(false)
    }
    if (surface === 'agent') {
      expect(permission.getAttribute('aria-label')).toBe('完全访问')
      return
    }
    expect(permission).toBeNull()
    // A chat's room keys come back once the keyboard goes.
    await act(async () => { keyboard(false) })
    await page.viewport(width, 720)
    await until('the room keys are back', () => !u.get('[data-phone-composer-controls]').hidden)
    await waitForEntranceSettled(u.get('[data-slot="composer"]'), { subtree: true })
    expect(topics.getAttribute('aria-label')).toBe('话题')
    expect(agents.getAttribute('aria-label')).toBe('智能体')
    await page.elementLocator(topics).click()
    await expect.element(page.getByTestId('phone-room-controls-sheet')).toBeVisible()
    const menu = page.getByTestId('phone-room-controls-sheet').element()
    await waitForEntranceSettled(menu)
    expect(topics.getAttribute('aria-expanded')).toBe('true')
    // The room's bottom drawer stands on the page's bottom, the keyboard's top.
    expect(menu.getBoundingClientRect().bottom).toBeCloseTo(u.get('[data-phone-shell]').getBoundingClientRect().bottom, 0)
  } finally {
    await act(async () => { keyboard(false); u.editor.blur() })
  }
})

it('keeps the key below the draft when Work cannot change the permissions, even while Work shows', async () => {
  permissionChange = undefined
  try {
    const { root } = await mount('agent', 'light', true)
    const u = view(root)
    await until('Work shows below the empty draft', () => !!u.get('[data-testid="agent-watch-create-model-device"]')?.checkVisibility())
    const permission = u.get<HTMLButtonElement>('.gg-composer-permission-trigger')
    expect(permission.checkVisibility()).toBe(true)
    expect(permission.getAttribute('aria-label')).toBe('完全访问')
  } finally {
    permissionChange = () => {}
  }
})

it('preserves the fallback permission label and focus when it has its own space above the tools', async () => {
  const scale = document.documentElement.style.getPropertyValue('--text-scale')
  try {
    permissionChange = undefined
    permissionName = 'Full Access only'
    document.documentElement.style.setProperty('--text-scale', '1.25')
    const { root } = await mount('agent', 'light', true)
    const u = view(root)
    await setText(u.editor, 'Ready to send?')
    await until('send available', () => !!u.send())
    const permission = u.get<HTMLButtonElement>('.gg-composer-permission-trigger')
    const icon = permission.querySelector('svg')!
    permission.focus()
    for (const width of [375, 320, 375]) {
      await page.viewport(width, 444)
      await waitForEntranceSettled(u.get('[data-slot="composer"]'), { subtree: true })
      expect(document.activeElement).toBe(permission)
      expect(permission.getAttribute('aria-label')).toBe(permissionName)
      expect(u.get('[data-slot="composer-bar"]').getBoundingClientRect().width).toBe(width - 24)
      expect(permission.getBoundingClientRect().right).toBeLessThanOrEqual(u.mic.getBoundingClientRect().left)
      expect(permission.getBoundingClientRect().bottom).toBeLessThanOrEqual(u.mic.getBoundingClientRect().top)
      expect(icon.getBoundingClientRect().width).toBe(0)
    }
  } finally {
    permissionChange = () => {}
    permissionName = '完全访问'
    document.documentElement.style.setProperty('--text-scale', scale)
  }
})

it.each(['edit', 'send', 'reverse'])('keeps the draft slot and last message in place through every closing frame: %s', async action => {
  const { root, onImSend } = await mount('im', 'light', true)
  await page.viewport(375, 488)
  const u = view(root)
  const composer = u.get('[data-slot="composer"]')
  const bar = u.get('[data-slot="composer-bar"]')
  const last = page.getByText('辛苦，等绿了一起合。').element()
  const tail = () => last.getBoundingClientRect().bottom
  await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')
  await waitForEntranceSettled(bar)
  const toggle = u.get('[data-phone-editor-toggle]')
  await act(async () => { toggle.click() })
  if (action === 'reverse') {
    const [opening] = bar.getAnimations()
    opening.pause()
    opening.currentTime = Number(opening.effect!.getTiming().duration) / 2
  } else await waitForEntranceSettled(bar)
  if (action === 'edit') await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')

  const close = action === 'send' ? u.send() : toggle
  const start = tail()
  close.click()
  let maxBottom = start
  let minHeight = composer.offsetHeight
  // Include the first compact frame: checking only the settled layout misses the one-frame jump.
  const compact: number[] = []
  while (compact.length < 2) {
    await new Promise(requestAnimationFrame)
    minHeight = Math.min(minHeight, composer.offsetHeight)
    const bottom = tail()
    maxBottom = Math.max(maxBottom, bottom)
    if (!composer.hasAttribute('data-phone-expanded')) compact.push(bottom)
  }
  if (action === 'send') {
    expect(onImSend).toHaveBeenCalledOnce()
    expect(u.editor.textContent).toBe('')
  }
  expect(composer.style.minHeight).toBe('')
  expect.soft(minHeight).toBeGreaterThan(0)
  expect.soft(maxBottom).toBeLessThanOrEqual(Math.max(start, compact[1]))
  expect(compact[0]).toBeLessThanOrEqual(compact[1])
})

it.each([
  { opening: true, from: 812, to: 492 }, { opening: true, from: 492, to: 812 },
  { opening: false, from: 812, to: 492 }, { opening: false, from: 492, to: 812 },
])('lands the editor, keys and fade on viewport $from → $to (opening: $opening)', async ({ opening, from, to }) => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(375, from)
  const u = view(root)
  await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')
  const bar = u.get('[data-slot="composer-bar"]')
  const list = u.get('[data-phone-chat-list]')
  const tools = u.get('[data-slot="composer-phone-chat-tools"]')
  await waitForEntranceSettled(bar)
  const inset = from - bar.getBoundingClientRect().bottom
  const toggle = u.get('[data-phone-editor-toggle]')
  await act(async () => { toggle.click() })
  if (!opening) {
    await waitForEntranceSettled(bar)
    toggle.click()
    await new Promise(requestAnimationFrame)
  }
  // Hold midway so a slow resize on CI cannot let the original motion finish by itself.
  const parts = [bar, tools, list].map(node => node.getAnimations()[0])
  for (const part of parts) {
    part.playbackRate = 0.01
    part.currentTime = Number(part.effect!.getTiming().duration) / 2
  }
  window.visualViewport!.dispatchEvent(new Event('resize'))
  expect(parts.every(part => part.playState === 'running')).toBe(true)
  const shell = u.get('.gg-phone-viewport-shell')
  const landing = async () => {
    while (shell.clientHeight !== to) await new Promise(requestAnimationFrame)
    return { bottom: bar.getBoundingClientRect().bottom, opacity: getComputedStyle(list).opacity,
      moving: parts.some(part => part.playState === 'running'), expanded: !!root.querySelector('[data-phone-expanded]') }
  }
  const first = landing()
  await page.viewport(375, to)
  expect(await first).toEqual({ bottom: opening ? to : to - inset, opacity: '1', moving: false, expanded: opening })
})

it('reverses the growing chat card, keys and messages in place on a second tap', async () => {
  const { root } = await mount('im', 'light', true)
  await page.viewport(375, 812)
  const u = view(root)
  await setText(u.editor, '第一行<br>第二行<br>第三行<br>第四行')
  const bar = u.get('[data-slot="composer-bar"]')
  const tools = u.get('[data-slot="composer-phone-chat-tools"]')
  const list = u.get('[data-phone-chat-list]')
  const toggle = u.get('[data-phone-editor-toggle]')
  await waitForEntranceSettled(bar)
  const compact = bar.getBoundingClientRect().top
  await act(async () => { toggle.click() })
  const parts = [bar, tools, list].map(node => node.getAnimations()[0])
  // Keep the second tap midway even on a busy worker.
  for (const part of parts) {
    part.playbackRate = 0.00001
    part.currentTime = Number(part.effect!.getTiming().duration) / 3
  }
  const top = () => bar.getBoundingClientRect().top
  const opacity = () => Number(getComputedStyle(list).opacity)
  const before = { top: top(), opacity: opacity() }
  await act(async () => { toggle.click() })
  await settle()
  expect(top()).toBeCloseTo(before.top, 0)
  expect(opacity()).toBeCloseTo(before.opacity, 2)
  await Promise.all(parts.map(part => part.ready))
  expect(parts.every(part => part.playbackRate < 0)).toBe(true)
  for (const part of parts) part.playbackRate = -1
  await until('the reversal releases the full editor', () => !root.querySelector('[data-phone-expanded]'))
  expect(top()).toBe(compact)
  expect(opacity()).toBe(1)
})
