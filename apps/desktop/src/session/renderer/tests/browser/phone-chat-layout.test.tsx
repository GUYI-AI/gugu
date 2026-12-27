import { createRef, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { ChatAreaPanel } from '@/components/ChatAreaPanel'
import { ChatSettingsPanel } from '@/components/chat/ChatSettingsPanel'
import { ChatHeaderActions } from '@/components/chat/ChatHeaderActions'
import { ChatAppsPicker } from '@/components/chat/ChatAppsPicker'
import { AddGroupMembers } from '@/components/chat/AddGroupMembers'
import { ForwardMessageDialog } from '@/components/chat/ForwardMessageDialog'
import { ImagePreviewProvider } from '@/components/ImagePreviewProvider'
import { ReadReceiptPopover } from '@/components/ReadReceiptPopover'
import { Popover } from '@/components/ui/Popover'
import { PhoneMessageSearch } from '@/mobile/chat/PhoneMessageSearch'
import { openImageViewer } from '@/lib/imageViewer'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import { Download, Reply } from '@/lib/icons'
import type { GroupChatSettings, GroupCollabSnapshot } from '@gugu/core/shared/types/chat'
import { AUTOMATION_TEST_IDS as ids } from '@/lib/automationDom'
import { formatCalendarDay } from '@/i18n/format'
import '@/i18n/registerMainCatalog'
import '@/i18n/registerContactsCatalog'
import { i18n, LocalizationProvider, getLocaleSnapshot, setLocalePreference } from '@/i18n'
import { PhoneChatPage, type PhoneChatPageHandle } from '@/mobile/PhoneChatPage'
import { PhoneViewportShell } from '@/mobile/PhoneViewportShell'
import { ThemeProvider } from '@/store/theme'
import { DevicesContext, useDevicesStore } from '@/store/devicesContext'
import { readThemePreference, writeThemePreference } from '@renderer/lib/theme/host-theme'
import { chat, contact, createReactHarness, device, displayIdentity, message, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { chatWindowStub } from '../../../../../../../tests/support/chatWindowStub'
import type { ConversationSnapshot } from '@/store/chatWindowCache'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/i18n/registerMessagingCatalog'
import '../../../../../../../tests/support/forget-workspace'

const topicOriginFixture = vi.hoisted(() => ({ enabled: false, arrives: null as Promise<void> | null }))
// The page reads the remembered folder from the account's own settings: none here. A read refused at the network is a
// failed read, which the page says and chooses nothing for.
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(), readUserSettingsConfig: async () => ({}) }))
vi.mock('@/lib/messageIngest', async original => {
  const existing = await original<typeof import('@/lib/messageIngest')>()
  return { ...existing, visibleMessageRows: (viewer: string, rows: Parameters<typeof existing.visibleMessageRows>[1]) =>
    topicOriginFixture.enabled && rows.every(row => row.id === 'topic-source-fixture') ? Promise.resolve(rows) : existing.visibleMessageRows(viewer, rows) }
})
vi.mock('@/lib/identityReadAdapter', async original => {
  const existing = await original<typeof import('@/lib/identityReadAdapter')>()
  return { ...existing, readDisplayIdentities: (ids: readonly string[], signal?: AbortSignal) =>
    topicOriginFixture.enabled && ids.length === 1 && ids[0] === 'source-author'
      ? Promise.resolve([displayIdentity('source-author', { display_name: '来源作者' })]) : existing.readDisplayIdentities(ids, signal) }
})

vi.mock('@/lib/chat', async original => ({
  ...await original<object>(), ...await import('../../../../../../../tests/support/contactsChatServiceTestDouble'),
  readAuthorizedMessageById: async (id: string) => topicOriginFixture.enabled && id === 'topic-source-fixture'
    ? (await topicOriginFixture.arrives, message({ id, chat_id: 'group', sender_user_id: 'source-author', content: '来源原文' })) : null,
}))
const topicHooks = vi.hoisted(() => vi.fn((chatId: string) => ({
  hooks: [{ id: 'build', chatId, name: 'CI', token: 'fixture-only', targetUserIds: [], createdAt: '2026-01-01T00:00:00Z' }],
  error: null,
})))
vi.mock('@/components/chat/useGroupWebhooks', () => ({ useGroupWebhooks: topicHooks }))
vi.mock('@/lib/topics', async original => ({ ...await original<object>(), topicService: { listTopicsOfChat: vi.fn(async () => []) } }))
vi.mock('@gugu/core/cloud/config', async original => ({
  ...await original<object>(), getSupabaseUrl: () => 'http://supabase.test.local', getSupabaseAnonKey: () => 'synthetic-key',
}))
vi.mock('@/hooks/useAgentFloodNotice', () => ({ useAgentFloodNotice: () => ({ noticeMessageId: null, reload: vi.fn() }) }))
vi.mock('@/lib/messages/messageStar', async original => ({ ...await original<object>(), useMessageStarred: () => false }))
vi.mock('@/platform', async original => {
  const { platform, ...rest } = await original<typeof import('@/platform')>()
  return { ...rest, platform: { ...platform, kind: 'web' } }
})
const f18 = vi.hoisted(() => ({ enabled: false, hostId: 'f18-test-computer', title: '', options: vi.fn(), models: vi.fn(), create: vi.fn() }))
vi.mock('@/lib/groups/groupMounts', async original => {
  const real = await original<typeof import('@/lib/groups/groupMounts')>()
  return { ...real, useGroupMounts: () => ({ state: 'value', value: [], error: null }),
    useAgentCreationMounts: (chatId: string | null) => f18.enabled && chatId === 'group'
      ? { state: 'value', value: [{ chatId, deviceId: f18.hostId, path: '/work/gugu', createdAt: '2026-01-01T00:00:00Z' }], stale: false, error: null }
      : real.useAgentCreationMounts(chatId) }
})
vi.mock('@/components/session-watch/sessionpage-rpc', async original => {
  const real = await original<typeof import('@/components/session-watch/sessionpage-rpc')>()
  return { ...real,
    fetchCreateOptions: (deviceId: string) => deviceId === f18.hostId ? f18.options(deviceId) : real.fetchCreateOptions(deviceId),
    fetchCreateModels: (...args: Parameters<typeof real.fetchCreateModels>) => args[0] === f18.hostId ? f18.models(...args) : real.fetchCreateModels(...args),
    createSession: (...args: Parameters<typeof real.createSession>) => args[0] === f18.hostId ? f18.create(...args) : real.createSession(...args) }
})
vi.mock('@renderer/features/sidebar/inner-sidebar-scope', async original => ({ ...await original<object>(), agentHomeGroup: () => null }))
vi.mock('@/components/appSlot/hereHost', async original => ({ ...await original<object>(), HERE_HOST: 'phone' }))
vi.mock('@renderer/features/apps/installed-apps', async original => {
  const real = await original<typeof import('@renderer/features/apps/installed-apps')>()
  const inventory = new real.InstalledApps({
    extensions: [], invalid: [], icons: {}, appIcons: {}, dock: [], hiddenTabs: {},
    disabled: [], autoUpdateOff: [], quit: [], disclosure: {}, origins: {}, openWith: {}, publishers: {},
  }, 'zh-CN')
  inventory.appsIn = () => [
    { extensionId: 'notes-fixture', name: '排版笔记', kind: 'notes-fixture.panel', iconDataUrl: null },
    { extensionId: 'files-fixture', name: '示例文件', kind: 'files-fixture.panel', iconDataUrl: null },
  ]
  return { ...real, useInstalledApps: () => ({ state: 'value', value: inventory }) }
})
const { roster, settings } = vi.hoisted(() => ({
  roster: { humans: ['user-1', 'reader'].map(id => ({ id, role: 'member' as const, type: 'human' as const, account_status: null })), agents: [], sessions: [], scheduler: { chat_id: 'group', summary: null, updated_at: '2026-01-01T00:00:00Z', paused: false, queue_count: 0, blocked_count: 0 } },
  settings: { settings: null as GroupChatSettings | null, error: null, reload: vi.fn(), setAvatarUrl: vi.fn(), update: vi.fn(), setError: vi.fn(), write: vi.fn() },
}))
vi.mock('@/hooks/useRoomCollab', async original => ({ ...await original<object>(), useRoomCollab: () => ({ snapshot: roster, error: null, reload: vi.fn() }) }))
vi.mock('@/components/chat/useGroupChatSettings', async original => ({ ...await original<object>(), useGroupChatSettings: () => settings, writeGroupSettings: settings.write }))

const originalLocale = getLocaleSnapshot().preference
const originalTheme = readThemePreference()
let harness: ReturnType<typeof createReactHarness>
afterEach(() => {
  harness?.cleanup()
  settings.settings = null
  settings.write.mockReset()
  topicOriginFixture.enabled = false
  topicOriginFixture.arrives = null
  f18.enabled = false
  f18.title = ''
  f18.options.mockReset()
  f18.models.mockReset()
  f18.create.mockReset()
  document.documentElement.removeAttribute('data-phone-root')
  setLocalePreference(originalLocale)
  writeThemePreference(originalTheme)
})
type Chat = 'group' | 'topic' | 'dm'
type View = 'details' | 'messages' | 'empty' | 'actions' | 'textFile' | 'apps' | 'invite' | 'failure' | 'receipt' | 'allReadReceipt' | 'forward' | 'search' | 'gallery'
type Row = ReturnType<typeof chat>
function listedChats(active: Row, group: Row, source: Row | null = group) {
  return active === group || !source ? [active] : [active, source]
}
const noop = () => {}
const done = async () => {}
function F18Devices({ children }: { children: ReactNode }) {
  const inherited = useDevicesStore()
  return <DevicesContext.Provider value={{ ...inherited, devices: [device(f18.hostId, [], { label: 'Mac Studio' })] }}>
    {children}
  </DevicesContext.Provider>
}
function fixturePanel({ view, kind, active, group, mobile, width, members, shownRoster,
  onTogglePinned, onSetNotificationLevel, onOpenApp, onCloseApps }: {
  view: View
  kind: Chat
  active: Row
  group: Row
  mobile: boolean
  width: number
  members: boolean
  shownRoster: GroupCollabSnapshot
  onTogglePinned: () => Promise<void>
  onSetNotificationLevel: () => Promise<void>
  onOpenApp: () => void
  onCloseApps: () => void
}) {
  const receiptHandle = Popover.createHandle<string>()
  return view === 'details' ? <ChatSettingsPanel activeChat={active} initialPage={members ? 'members' : undefined} opening={1} messages={[]} mobile={mobile} currentUserId="user-1"
    memberProfiles={shownRoster.humans.map(person => ({ ...person, displayName: person.id === 'reader' ? 'Alex' : 'Kai', avatar: null, email: null }))}
    groupCollabSnapshot={kind === 'dm' ? null : shownRoster} onClose={noop} groupAgentStatuses={{}} onSetNotificationLevel={onSetNotificationLevel}
    onTogglePinned={onTogglePinned} onReloadGroupCollab={done} onLeaveGroup={done} onDissolveGroup={done} />
    : view === 'apps' ? <ChatAppsPicker chatId={active.id} mobile={mobile} onOpen={onOpenApp} onClose={onCloseApps} anchor={createRef<HTMLButtonElement>()} />
    : view === 'invite' ? <AddGroupMembers chatId={active.id} snapshot={roster} settings={settings.settings}
      canInviteHumans={!!settings.settings?.allow_member_invite} onClose={noop} onReload={done} />
    : view === 'receipt' || view === 'allReadReceipt' ? <>
      <Popover.Trigger handle={receiptHandle} payload="receipt-fixture" render={<button type="button" data-testid="message-read-receipt" style={{ margin: 28, alignSelf: 'start', height: 20 }}>已读 14</button>} />
      <ReadReceiptPopover handle={receiptHandle} receiptOf={() => ({ readers: receiptMembers(14), unreaders: view === 'allReadReceipt' ? [] : receiptMembers(2, 14) })}
        profileOf={() => null} testId="message-read-receipt-panel" />
      </>
    : view === 'forward' ? <ForwardMessageDialog chats={[group, chat({ id: 'target-a', name: '布局交流', kind: 'group' }),
      chat({ id: 'target-b', name: '样例讨论', kind: 'group' }),
      chat({ id: 'target-topic', name: '转发的样例话题', kind: 'topic', source_chat_id: 'group' }),
      chat({ id: 'target-long-a', name: '年度财务计划讨论组甲', kind: 'group' }),
      chat({ id: 'target-long-b', name: '年度财务计划讨论组乙', kind: 'group' })]}
      ownerId="user-1" sourceChatId="group" messages={[message({ content: '这是用来核对转发的示例消息。' })]}
      onForward={done} onClose={noop} />
    : view === 'gallery' ? <ImagePreviewProvider><button type="button" onClick={() => openImageViewer(galleryImages)}>打开样图</button><button type="button" onClick={() => openImageViewer(galleryImages.slice(0, 1))}>打开单张样图</button></ImagePreviewProvider>
    : view === 'textFile' ? <MessageFilePreviewPanel mobile={mobile} kind="text" file={{ fileName: '布局检查.txt', mimeType: 'text/plain', sizeBytes: 105 }}
      loading={false} content="检查窄屏布局。打开文件，选中文字，再返回会话。" onBack={noop} onClose={noop}
      viewerRef={createRef<HTMLElement>()} actions={[
        { key: 'forward', label: '转发', icon: Reply, onSelect: noop },
        { key: 'download', label: '下载', icon: Download, onSelect: noop },
      ]} />
    : view === 'actions' ? <div data-chat-workspace-header="split"><div data-chat-workspace-chat-header="" style={{ width }} className="flex items-center">
      <ChatHeaderActions mobile={mobile} room={{ snapshot: roster, settings: null, onReload: done }} isRoomChat isGroupChat={kind === 'group'} infoShown={false} showHeaderMenu={false}
        moreButtonRef={createRef()} onSearch={noop} onOpenFolder={noop} onOpenInfo={noop} onCloseInfo={noop} onToggleHeaderMenu={noop} onCloseHeaderMenu={noop} />
    </div></div>
    : <div className="flex min-h-0 min-w-0 flex-[1_1_auto]"><ChatAreaPanel mobile={mobile} imPage chatId={active.id} navigationTarget onBack={noop} />
      {view === 'search' && <PhoneMessageSearch />}</div>
}

function fixtureMessages(chatId: string, view: View, en: boolean, signedViewport: boolean) {
  const created = new Date()
  created.setHours(9, 41, 0, 0)
  if (view !== 'messages' && view !== 'failure') return []
  return [0, 5].map(minute => message({
    id: 'text-' + minute, chat_id: chatId, seq: minute + 1, sender_user_id: signedViewport && minute === 5 ? 'user-1' : 'reader', is_mine: signedViewport && minute === 5,
    created_at: new Date(created.getTime() + 60000 * minute).toISOString(),
    ...(view === 'failure' && minute === 5 ? { local_send_state: 'failed' as const, local_send_retryable: true } : {}),
    content: minute ? en ? 'See you at ten.' : '十点见。' : en ? 'The samples arrived.' : '样品到了。',
  }))
}

function fixtureViewportWidth(view: View, mobile: boolean, width?: number) {
  if (width !== undefined) return width
  if (!mobile) return 1100
  return view === 'actions' ? 430 : 375
}

const fixtureTopicTitle = (english: boolean, override?: string) => override ?? (english ? 'Colors' : '配色')
const fixtureTopic = (group: Row, english: boolean, title?: string) => chat({
  ...group, id: 'topic', kind: 'topic', avatar: null, name: fixtureTopicTitle(english, title), source_chat_id: group.id,
  ...(topicOriginFixture.enabled && { source_message_id: 'topic-source-fixture' }),
})

async function mount(kind: Chat, view: View, mobile = true, language: 'en-US' | 'zh-CN' = 'en-US', theme: 'light' | 'dark' = 'light', members = false, source?: Row | null, dimensions?: { width: number; height: number }, topicTitle?: string, others: readonly Row[] = []) {
  const width = fixtureViewportWidth(view, mobile, dimensions?.width)
  await page.viewport(width, dimensions?.height ?? 812)
  const en = language === 'en-US'
  writeThemePreference(theme)
  setLocalePreference(language)
  await i18n.changeLanguage(language)
  if (mobile) document.documentElement.setAttribute('data-phone-root', '')
  harness = createReactHarness()
  const group = chat({ id: 'group', kind: 'group', name: f18.title || (en ? 'Design' : '设计组') })
  const active = kind === 'topic' ? fixtureTopic(group, en, topicTitle)
    : kind === 'dm' ? chat({ ...group, id: 'dm', kind, name: 'Alex', peer_user_id: 'reader' }) : group
  const shownRoster = dimensions && members && kind === 'group' ? profileRoster : roster
  const state = chatWindowStub()
  const rows = fixtureMessages(active.id, view, en, !!dimensions)
  state.write(active.id, () => rows)
  const snapshot = state.conversations.read(active.id)
  const settled: ConversationSnapshot = { ...snapshot, loading: false, openSettled: true }
  const onTogglePinned = vi.fn(done)
  const onSetNotificationLevel = vi.fn(done)
  const onOpenApp = vi.fn()
  const onCloseApps = vi.fn()
  const panel = fixturePanel({ view, kind, active, group, mobile, width, members, shownRoster,
    onTogglePinned, onSetNotificationLevel, onOpenApp, onCloseApps })
  const host = harness.container
  host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--bg);color:var(--fg)'
  await renderWithAppProviders(harness, <ThemeProvider><LocalizationProvider>
    {mobile ? <PhoneViewportShell mobile data-phone-shell="" data-ta-scope="" data-gugu-shell-phase="active"
      style={{ display: 'flex', width: '100vw', flexDirection: 'column', position: 'fixed', left: 0, overflow: 'hidden', background: 'var(--bg)' }}>
      <PhoneChatPage ref={createRef<PhoneChatPageHandle>()} mobile shown enabled desktopShown={false} place={active.id} onBack={noop}>
        {f18.enabled ? <F18Devices>{panel}</F18Devices> : panel}
      </PhoneChatPage>
    </PhoneViewportShell> : panel}
  </LocalizationProvider></ThemeProvider>, {
    auth: { id: 'user-1', avatarUrl: '' }, contacts: view === 'invite' ? { contacts: [
      contact({ id: 'reader', display_name: '已在群里的样例成员', avatar: null }),
      contact({ id: 'person-a', display_name: '陈雨', avatar: null }),
      contact({ id: 'person-b', display_name: '林北', avatar: null }),
    ] } : {},
    chat: { conversations: { ...state.conversations, read: () => settled },
      activeChat: active, activeChatId: active.id, chats: [...listedChats(active, group, source), ...others],
      identitiesById: { 'user-1': displayIdentity('user-1', { display_name: 'Kai' }), reader: displayIdentity('reader', { display_name: 'Alex' }),
        ...(shownRoster === profileRoster ? { 'profile-fixture-agent': displayIdentity('profile-fixture-agent', {
          display_name: '布局验收智能体', type: 'agent', owner_user_id: 'reader',
        }) } : {}) } },
  })
  if (view === 'messages' || view === 'failure') await until('both messages laid out', () => !!host.querySelector('[data-msg-id="text-5"][data-laid-out]'))
  await document.fonts.ready
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  return { host, rows, onTogglePinned, onSetNotificationLevel, onOpenApp, onCloseApps }
}

it.each(['light', 'dark'] as const)('keeps the phone conversation identity and actions clear at 347px (%s)', async theme => {
  const { host } = await mount('group', 'messages', true, 'zh-CN', theme)
  await page.viewport(347, 754)
  const header = host.querySelector<HTMLElement>('[data-chat-area-header]')!
  const chip = header.querySelector<HTMLElement>('.gg-phone-conversation-heading')!
  const actions = [...header.querySelectorAll<HTMLElement>('[data-slot="icon-button"]')]
  expect(actions).toHaveLength(3)
  expect(header.getBoundingClientRect().height).toBe(52)
  const typography = getComputedStyle(chip)
  expect([typography.fontSize, typography.lineHeight, typography.fontWeight]).toEqual(['15px', '20px', '600'])
  const bounds = chip.getBoundingClientRect()
  expect(bounds.height).toBe(36)
  expect(Math.abs(bounds.x + bounds.width / 2 - header.getBoundingClientRect().width / 2)).toBeLessThan(1)
  expect([typography.paddingTop, typography.paddingRight, typography.paddingBottom, typography.paddingLeft]).toEqual(['6px', '4px', '6px', '6px'])
  expect(actions[2]!.getBoundingClientRect().left - actions[1]!.getBoundingClientRect().left).toBe(44)
  for (const action of actions) {
    const hit = action.getBoundingClientRect()
    const glyph = action.querySelector('svg')!.getBoundingClientRect()
    expect([hit.width, hit.height, glyph.width, glyph.height]).toEqual([44, 44, 20, 20])
    expect(hit.y + hit.height / 2 - header.getBoundingClientRect().y).toBe(26)
    const face = getComputedStyle(action, "::before")
    expect([face.top, face.right, face.bottom, face.left]).toEqual(["4px", "4px", "4px", "4px"])
    expect(hit.right <= bounds.left || hit.left >= bounds.right).toBe(true)
  }
  await userEvent.click(chip)
  expect(document.querySelector('[data-testid="phone-conversation-details"]')).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  await until('quick settings closed', () => !document.querySelector('[data-testid="phone-conversation-details"]'))
})

const waiting = (id: string, calls: number, extra?: Partial<Row>) => chat({ id, kind: 'dm', name: id, calls, ...extra })

const backArrow = (back: Element) => back.querySelector('svg')!.getBoundingClientRect().x

it.each(['group', 'dm'] as const)('grows the %s back button around what waits in the other conversations', async kind => {
  const others = [
    waiting('other', 3),
    waiting('other-topic', 4, { kind: 'topic', source_chat_id: 'other' }),
    waiting('muted', 50, { is_muted: true }),
    waiting('own-topic', 60, { kind: 'topic', source_chat_id: kind === 'dm' ? 'dm' : 'group' }),
  ]
  await mount(kind, 'empty')
  const arrowAlone = backArrow(page.getByRole('button', { name: 'Back to chats', exact: true }).element())
  harness.cleanup()
  await mount(kind, 'empty', true, 'en-US', 'light', false, undefined, undefined, undefined, others)
  const back = page.getByRole('button', { name: 'Back to chats, 7 unread elsewhere' })
  await expect.element(back).toBeVisible()
  const count = back.element().querySelector<HTMLElement>('.gg-phone-back-count')!
  expect(count.textContent).toBe('7')
  // One capsule: the button keeps its height and the arrow its place, and a single digit is a circle inside the glass.
  const box = back.element().getBoundingClientRect()
  const mark = count.getBoundingClientRect()
  expect([box.height, mark.width, mark.height]).toEqual([44, 24, 24])
  expect([mark.top - box.top, box.bottom - mark.bottom, box.right - mark.right]).toEqual([10, 10, 10])
  expect(backArrow(back.element())).toBe(arrowAlone)
})

it('shows the arrow alone when nothing waits elsewhere', async () => {
  const { host } = await mount('group', 'empty', true, 'en-US', 'light', false, undefined, undefined, undefined, [waiting('muted', 5, { is_muted: true })])
  const back = page.getByRole('button', { name: 'Back to chats', exact: true })
  await expect.element(back).toBeVisible()
  expect([back.element().getBoundingClientRect().width, back.element().getBoundingClientRect().height]).toEqual([44, 44])
  expect(host.querySelector('.gg-phone-back-count')).toBeNull()
})

it('keeps a long title clear of 99+ in the back button at 347px', async () => {
  f18.title = 'A group whose name is far too long for the head of a narrow phone'
  const { host } = await mount('group', 'empty', true, 'en-US', 'light', false, undefined, undefined, undefined, [waiting('other', 120)])
  await page.viewport(347, 754)
  const count = host.querySelector<HTMLElement>('.gg-phone-back-count')!
  expect(count.textContent).toBe('99+')
  const back = count.closest('button')!.getBoundingClientRect()
  expect(count.getBoundingClientRect().right).toBeLessThan(back.right)
  expect(back.right).toBeLessThanOrEqual(host.querySelector('.gg-phone-conversation-heading')!.getBoundingClientRect().left)
})

it.each(['group', 'topic', 'dm'] as const)('shows the same phone detail controls for %s', async kind => {
  const { host, onTogglePinned, onSetNotificationLevel } = await mount(kind, 'details')
  const pin = host.querySelector<HTMLElement>(`[data-testid="${ids.chatDrawerPinSwitch}"]`)!
  expect(pin).toBeTruthy()
  expect(pin.parentElement!.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
  const levels = host.querySelector<HTMLElement>(`[data-testid="${ids.chatDrawerNotifyLevel}"]`)!
  expect(levels.querySelectorAll('[aria-pressed]')).toHaveLength(3)
  expect(levels.getBoundingClientRect().bottom).toBeLessThanOrEqual(pin.getBoundingClientRect().top)
  await userEvent.click(pin)
  expect(onTogglePinned).toHaveBeenCalledWith(true)
  await userEvent.click(host.querySelector<HTMLElement>(`[data-testid="${ids.chatDrawerNotifyLevelImportant}"]`)!)
  expect(onSetNotificationLevel).toHaveBeenCalledWith('important')
})

it.each(['group', 'topic', 'dm'] as const)('uses the phone clock, then separates the five-minute gap in %s', async kind => {
  const { host, rows } = await mount(kind, 'messages')
  const label = (index: number) => formatCalendarDay(rows[index]!.created_at, { withTime: true }, 'en-US')
  const clocks = [...host.querySelectorAll('[data-msg-id] [data-slot="chip"]')].map(el => el.textContent)
  expect(clocks).toContain(label(1))
  expect(clocks).not.toContain(label(0))
})

it.each(['group', 'topic', 'dm'] as const)('shares the empty phone state in %s', async kind => {
  const { host } = await mount(kind, 'empty')
  expect(host.textContent).toContain(i18n.t('messaging:chatArea.mobileEmpty.title'))
  expect(host.textContent).toContain(i18n.t('messaging:chatArea.mobileEmpty.hint'))
  expect(!!host.querySelector('[data-testid="phone-group-empty"]')).toBe(kind === 'group')
})

it.each(['topic', 'group'] as const)('separates visible members and apps in labeled %s phone headers', async kind => {
  const { host } = await mount(kind, 'actions')
  const members = host.querySelector(`[data-testid="${ids.chatHeaderMembersButton}"]`)!
  expect(members.nextElementSibling?.matches('span.border-s')).toBe(true)
})


it('returns to topic details after opening the member list from there', async () => {
  const { host } = await mount('topic', 'details')
  const members = host.querySelector<HTMLElement>('[data-testid="group-settings-members"]')
  expect(members).toBeTruthy()
  await userEvent.click(members!)
  expect(host.querySelector('[data-testid="member-list-panel"]')).toBeTruthy()
  await userEvent.click(page.getByRole('button', { name: i18n.t('messaging:common.back'), exact: true }))
  expect(host.querySelector('[data-testid="group-settings-members"]')).toBeTruthy()
})

it('still opens the roster directly from the topic members shortcut', async () => {
  const { host } = await mount('topic', 'details', true, 'en-US', 'light', true)
  expect(host.querySelector('[data-testid="member-list-panel"]')).toBeTruthy()
  expect(host.querySelector('[data-testid="group-settings-members"]')).toBeNull()
})

const direct = (peer = 'reader', alias: string | null = null) =>
  chat({ id: 'group', kind: 'dm', name: 'Not the peer name', peer_user_id: peer, peer_alias: alias })

it.each([
  ['en-US', direct(), 'Alex', 'From direct chat with Alex', 'Back to direct chat'],
  ['zh-CN', direct('reader', '小周'), '小周', '来自私聊「小周」', '回到私聊'],
  ['zh-CN', undefined, '设计组', '来自群「设计组」', '回到群'],
  ['en-US', null, '', '', 'Back'],
  ['zh-CN', direct('missing'), '', '', '回到私聊'],
] as const)('names the source on desktop and phone in %s: %s', async (locale, source, name, subtitle, back) => {
  const desktop = await mount('topic', 'details', false, locale, 'light', false, source)
  expect(desktop.host.querySelector('[data-testid="chat-details-back-to-group"]')?.textContent).toBe(back)
  if (subtitle) expect(desktop.host.textContent).toContain(subtitle)
  else expect(desktop.host.textContent).not.toMatch(/来自|From |Not the peer name/)
  harness.cleanup()
  const phone = await mount('topic', 'empty', true, locale, 'light', false, source)
  const heading = phone.host.querySelector<HTMLElement>('[data-phone-topic-title]')!
  expect(heading.querySelector('[data-phone-header-source]')?.textContent ?? '').toBe(name)
  await userEvent.click(heading)
  const card = document.querySelector('.gg-room-card')!
  if (name) expect(card.textContent).toContain(name)
  else expect(card.textContent).not.toContain('Not the peer name')
  await userEvent.keyboard('{Escape}')
  await page.getByTestId('phone-room-topics').click()
  await page.getByRole('menuitem', { name: back, exact: true }).click()
})

it.each(['dm', 'topic', 'group'] as const)('shows Find and separates only visible members in a desktop %s', async kind => {
  const { host } = await mount(kind, 'empty', false)
  const header = host.querySelector('[data-chat-area-header]')!
  expect(header.querySelectorAll('span.border-s')).toHaveLength(kind === 'dm' ? 1 : 2)
  await page.getByTestId(ids.chatHeaderMoreButton).click()
  const find = page.getByTestId(ids.chatHeaderSearchButton)
  await expect.element(find).toBeVisible()
  expect(find.element().querySelector('.gg-menu-item-shortcut')?.textContent).toMatch(/F$/)
})

const laneBViewport = { width: 348, height: 694 }

function expectSignedPhoneRowTitle(row: Element) {
  const label = row.querySelector('.gg-list-row-title')!
  const typography = getComputedStyle(label)
  expect([typography.fontSize, typography.lineHeight]).toEqual(['15px', '20px'])
}

const profileRoster: GroupCollabSnapshot = {
  humans: [{ id: 'user-1', role: 'owner', type: 'human', account_status: null }, { id: 'reader', role: 'member', type: 'human', account_status: null }],
  agents: [{ id: 'profile-fixture-agent', role: 'member', type: 'agent', account_status: null, listen_mode: 'active' }],
}
const receiptMembers = (count: number, after = 0) => Array.from({ length: count }, (_, i) => ({
  id: `person-${i + after + 1}`, displayName: `样例成员 ${i + after + 1}`, avatar: null, isAgent: false,
}))
const galleryImages = ['#84B4D3', '#F1BB8F'].map((color, index) => ({
  url: 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260"><rect width="400" height="260" fill="${color}"/><path d="M80 130H310M265 85l45 45-45 45" fill="none" stroke="#F8F9FB" stroke-width="14"/></svg>`),
  alt: `样图 ${index + 1}`, size: { width: 400, height: 260 },
}))
async function captureLaneB(flow: string) {
  expect([window.innerWidth, window.innerHeight]).toEqual([laneBViewport.width, laneBViewport.height])
  if (import.meta.env.VITE_PHONE_2694_B_CAPTURE) {
    await document.fonts.ready
    await page.screenshot({ path: `__screenshots__/phone-2694-b/${flow}-${window.innerWidth}x${window.innerHeight}.png`, animations: 'disabled' })
  }
}

const groupPolicy: GroupChatSettings = {
  id: 'group', my_role: 'owner', can_manage: true, can_dissolve: true, can_archive_topic: false,
  creator_user_id: 'user-1', name: '手机体验小组', status: 'active', group_prompt: null,
  default_agent_type: null, description: null, max_members: 100, allow_member_invite: true,
  invite_link_enabled: true, agent_join_approval: true, join_mode: 'open', avatar_url: null,
  is_discoverable: false, agent_flood_threshold: null, agent_flood_threshold_effective: 5,
}

function mountLaneB(kind: Chat, view: View) {
  return mount(kind, view, true, 'zh-CN', 'light', false, undefined, laneBViewport)
}

it.each([
  [false, '设计组'], [true, '手机界面跨车道验收需要截断的超长群名称'],
] as const)('Lane B F18: opens the real create page and returns to the same group (long heading=%s)', async (long, title) => {
  f18.enabled = true
  f18.title = title
  f18.options.mockResolvedValue({ projects: [], lastUsed: null, harnesses: [{ id: 'codex', name: 'Codex',
    status: 'available', watchable: true, sessionViews: ['general'], permissionModes: [] }] })
  f18.models.mockResolvedValue({ harness: 'codex', transport: 'acp', selected: 'gpt-6', selectedEffort: null, efforts: [],
    harnessState: 'ready', harnessAuth: 'signed-in', selectedCredential: 'fixture-only',
    models: [{ id: 'gpt-6', name: 'GPT-6', description: 'ChatGPT Plus', subscription: true, source: 'harness' }] })
  const { host } = await mountLaneB('group', 'messages')
  const header = host.querySelector<HTMLElement>('[data-chat-area-header]')!
  const create = page.getByRole('button', { name: '新建智能体', exact: true })
  const createButton = create.element()
  expect(header.contains(createButton)).toBe(true)
  expect(createButton.classList.contains('gg-room-create')).toBe(true)
  const target = createButton.getBoundingClientRect()
  expect([target.width, target.height]).toEqual([44, 44])
  const heading = header.querySelector('.gg-phone-conversation-heading')!.getBoundingClientRect()
  expect(heading.right).toBeLessThanOrEqual(target.left)
  expect(createButton.contains(document.elementFromPoint(target.x + target.width / 2, target.y + target.height / 2))).toBe(true)
  await create.click()

  const sheet = page.getByTestId('phone-group-agent-sheet')
  await expect.element(sheet).toBeVisible()
  expect(sheet.element().getAttribute('data-sheet-fullscreen')).toBe('true')
  await expect.element(sheet.getByTestId('phone-task-target-place')).toBeEnabled()
  // The place is read (the memory, the mounts) before its row names it.
  await until('the place names the group folder', () => sheet.getByTestId('phone-task-target-place').element().getAttribute('aria-label')?.includes('gugu') === true)
  // owner 12-24: the place and, under it, the agent and model, a row each.
  const caption = sheet.getByTestId('phone-task-target-caption').element()
  await until('the model is named under the place', () => caption.querySelector('[data-testid="phone-task-target-model"]') !== null)
  const model = caption.querySelector<HTMLElement>('[data-testid="phone-task-target-model"]')!
  expect(model.getBoundingClientRect().top).toBeGreaterThanOrEqual(sheet.getByTestId('phone-task-target-place').element().getBoundingClientRect().bottom)
  await until('the online group computer is read through the real create page', () => f18.options.mock.calls.length > 0)
  expect(f18.options).toHaveBeenCalledWith(f18.hostId)
  await until('the selected online harness lists its models', () => f18.models.mock.calls.length > 0)
  if (!long) await captureLaneB('F18')
  await sheet.getByRole('button', { name: '返回', exact: true }).click()
  await until('only the creation page closed', () => !document.querySelector('[data-testid="phone-group-agent-sheet"]'))
  expect(host.querySelector('[data-chat-area-header]')).toBe(header)
  await expect.element(create).toBeVisible()
  expect(f18.create).not.toHaveBeenCalled()
})

it('Lane B F21/F23: follows the links on the group information page', async () => {
  settings.settings = groupPolicy
  const { host } = await mountLaneB('group', 'details')
  const details = host.querySelector<HTMLElement>('[data-phone-details=group]')!
  expect(details.querySelector('[data-testid="group-name-display"]')?.textContent).toContain(groupPolicy.name)
  expect(details.querySelector('[data-testid="group-settings-manage"]')).toBeTruthy()
  await captureLaneB('F21')
  details.scrollTop = details.scrollHeight
  await new Promise(requestAnimationFrame)
  await captureLaneB('F23')
  await page.getByTestId('group-settings-rules').click()
  await expect.element(page.getByRole('textbox', { name: i18n.t('messaging:group.settings.rules') })).toBeVisible()
})

it('Lane B F22: shows editable phone group policy without removing accessible descriptions', async () => {
  settings.settings = groupPolicy
  await mountLaneB('group', 'details')
  await page.getByTestId('group-settings-manage').click()
  const policy = page.getByRole('combobox', { name: i18n.t('messaging:group.settings.joinMode'), exact: true })
  await expect.element(policy).toHaveValue('open')
  const visibleValue = policy.element().parentElement!.querySelector('.gg-room-manage-policy-value')!
  expect(visibleValue.textContent).toBe(i18n.t('messaging:group.settings.joinModeOptions.open'))
  expect(document.querySelectorAll('.gg-room-page-head button[data-phone-page-back]')).toHaveLength(1)
  expect(visibleValue.querySelector('svg')).toBeTruthy()
  const description = policy.element().getAttribute('aria-describedby')
  expect(description && document.getElementById(description)?.textContent).toBeTruthy()
  await captureLaneB('F22')
  await policy.selectOptions('approval')
  expect(settings.update).toHaveBeenCalledWith({ join_mode: 'approval' })
})

it.each([['topic', 'F27'], ['dm', 'F28']] as const)('Lane B %s: shows participants and notification controls', async (kind, flow) => {
  const { host } = await mountLaneB(kind, 'details')
  const details = host.querySelector(`[data-phone-details=${kind}]`)!
  expect(details.querySelectorAll('[aria-pressed]')).toHaveLength(3)
  expect(details.querySelector(`[data-testid="${ids.chatDrawerPinSwitch}"]`)).toBeTruthy()
  if (kind === 'dm') {
    const faces = [...details.querySelectorAll('.gg-room-faces button')]
    expect(faces).toHaveLength(2)
    expect(faces.map(face => face.getBoundingClientRect().width)).toEqual([32, 32])
    // Face and name both start on the text line, 20 px in.
    const cell = faces[0].closest('.gg-room-faces > div')!
    expect([faces[0], cell.lastElementChild!].map(item => item.getBoundingClientRect().x - details.getBoundingClientRect().x)).toEqual([20, 20])
  }
  await captureLaneB(flow)
})

it('Lane B F27: truncates long topic names and keeps the member and leave paths separate', async () => {
  const longTitle = '这是一个很长的话题名称，需要在手机话题设置页保留一行并使用省略号。'
  const { host } = await mount('topic', 'details', true, 'zh-CN', 'light', false, undefined, laneBViewport, longTitle)
  const details = host.querySelector('[data-phone-details=topic]')!
  const members = details.querySelector('[data-testid=group-settings-members]')!
  const preview = details.querySelector('[data-testid=phone-topic-member-preview]')!
  expect(members.getBoundingClientRect().bottom).toBeLessThanOrEqual(preview.getBoundingClientRect().top)
  expect([...preview.querySelectorAll('li > span[title]')].map(item => item.textContent)).toEqual(expect.arrayContaining(['我', 'Alex']))
  const name = details.querySelector('[data-testid=group-name-display] > div > span')!
  expect(name.textContent).toBe(longTitle)
  const titleStyle = getComputedStyle(name)
  expect([titleStyle.whiteSpace, titleStyle.textOverflow]).toEqual(['nowrap', 'ellipsis'])
  expect(name.scrollWidth).toBeGreaterThan(name.clientWidth)
  expect(members.querySelector('.gg-room-chevron')).not.toBeNull()
  const leave = page.getByTestId('topic-details-leave')
  // Leaving is a row as on the group page: the page's full width, no icon.
  const tile = leave.element().getBoundingClientRect()
  expect([tile.x, tile.width, tile.height]).toEqual([20, 308, 48])
  expect(leave.element().querySelector('svg')).toBeNull()
  expect([getComputedStyle(leave.element()).fontSize, getComputedStyle(leave.element()).fontWeight]).toEqual(['15px', '500'])
  await leave.click()
  await expect.element(page.getByText(i18n.t('messaging:topic.leaveHint'))).toBeVisible()
})

it('owner 12-19: a topic has a drawer head, its name over its group, with creation in its ⋯', async () => {
  f18.enabled = true
  f18.title = '设计组'
  f18.options.mockResolvedValue({ projects: [], lastUsed: null, harnesses: [] })
  const { host } = await mount('topic', 'empty', true, 'zh-CN', 'light', false, undefined, laneBViewport, '安卓体验')
  const header = host.querySelector<HTMLElement>('[data-phone-topic-header]')!
  const top = header.getBoundingClientRect().y
  const name = header.querySelector<HTMLElement>('.gg-phone-topic-head-name > .truncate')!, source = header.querySelector<HTMLElement>('[data-phone-header-source]')!
  expect([name.textContent, source.textContent]).toEqual(['安卓体验', '设计组'])
  const look = (element: HTMLElement) => { const style = getComputedStyle(element); return [style.fontSize, style.lineHeight, style.fontWeight] }
  expect([look(name), look(source)]).toEqual([['13px', '17px', '600'], ['10.5px', '13px', '400']])
  expect([name.getBoundingClientRect().y - top, source.getBoundingClientRect().y - top, source.getBoundingClientRect().x]).toEqual([11, 29, 16])
  const face = source.firstElementChild!.getBoundingClientRect()
  expect([face.width, face.height]).toEqual([12, 12])
  const [more, close, ...others] = [...header.querySelectorAll<HTMLElement>('.gg-icon-btn')]
  expect(others).toEqual([])
  for (const [key, x, faceLeft] of [[more, 260, '10px'], [close, 304, '4px']] as const) {
    const box = key.getBoundingClientRect(), drawn = getComputedStyle(key, '::before')
    expect([box.x, box.y - top, box.width, box.height]).toEqual([x, 1, 44, 44])
    expect([drawn.width, drawn.height, drawn.top, drawn.left]).toEqual(['30px', '30px', '9px', faceLeft])
    expect(key.contains(document.elementFromPoint(box.x + 22, box.y + 22))).toBe(true)
  }
  await page.elementLocator(more).click()
  await page.getByRole('menuitem', { name: '新建智能体', exact: true }).click()
  const sheet = page.getByTestId('phone-group-agent-sheet')
  await expect.element(sheet).toBeVisible()
  expect(f18.create).not.toHaveBeenCalled()
})

it('owner 12-19: a long topic name and a long group name end before the keys', async () => {
  const { host } = await mount('topic', 'empty', true, 'zh-CN', 'light', false,
    chat({ id: 'group', kind: 'group', name: '华东大区春季渠道运营与供应链协同总群（含仓配与客服）' }), laneBViewport, '关于三季度华东仓冷链运力调度异常复盘与备选承运商确认')
  const header = host.querySelector<HTMLElement>('[data-phone-topic-header]')!
  const keys = header.querySelector('.gg-phone-topic-actions')!.getBoundingClientRect()
  for (const line of header.querySelectorAll<HTMLElement>('[data-phone-topic-title] .truncate')) {
    expect(line.scrollWidth, line.textContent!).toBeGreaterThan(line.clientWidth)
    expect(line.getBoundingClientRect().right).toBeLessThanOrEqual(keys.left)
  }
  expect(header.querySelector('[data-chevron]')!.getBoundingClientRect().right).toBeLessThanOrEqual(keys.left)
  expect(header.offsetHeight).toBe(47)
})

it('aligns the desktop topic webhook label with the pin row and opens the list', async () => {
  settings.settings = { ...groupPolicy, id: 'topic' }
  await mount('topic', 'details', false, 'zh-CN')
  const entry = page.getByTestId('topic-settings-webhooks')
  const pin = page.getByTestId(ids.chatDrawerPinSwitch)
  expect(entry.getByText('Webhook').element().getBoundingClientRect().left)
    .toBe(pin.getByText('置顶对话').element().getBoundingClientRect().left)
  expect(entry.element().querySelectorAll('svg')).toHaveLength(2)
  await entry.click()
  await expect.element(page.getByTestId('group-webhook-list')).toBeVisible()
})

it('opens a group topic webhook with its own destination and recipient controls', async () => {
  settings.settings = { ...groupPolicy, id: 'topic' }
  await mountLaneB('topic', 'details')
  await page.getByTestId('topic-settings-webhooks').click()
  await expect.element(page.getByTestId('group-webhook-list')).toHaveTextContent('配色')
  expect(topicHooks).toHaveBeenLastCalledWith('topic')
  await page.getByTestId('group-webhook-row').click()
  await expect.element(page.getByTestId('webhook-topic-destination')).toHaveTextContent('配色')
  await expect.element(page.getByTestId('group-webhook-targets-edit')).toBeVisible()
  await page.getByTestId('topic-webhooks-back').click()
  await expect.element(page.getByTestId('group-webhook-list')).toBeVisible()
})

it('hides webhook management from an ordinary topic member', async () => {
  settings.settings = { ...groupPolicy, id: 'topic', can_manage: false, my_role: 'member' }
  const { host } = await mountLaneB('topic', 'details')
  expect(host.querySelector('[data-testid=topic-settings-webhooks]')).toBeNull()
})

it('does not expose webhooks for a direct chat topic even to its manager', async () => {
  settings.settings = { ...groupPolicy, id: 'topic' }
  const { host } = await mount('topic', 'details', true, 'zh-CN', 'light', false, direct(), laneBViewport)
  expect(host.querySelector('[data-testid=topic-settings-webhooks]')).toBeNull()
})

it('Lane B U21: does not create in a topic without an active group source', async () => {
  const { host } = await mount('topic', 'empty', true, 'zh-CN', 'light', false, direct(), laneBViewport, '私聊话题')
  await page.elementLocator(host.querySelector('[data-phone-topic-header] .gg-icon-btn')!).click()
  await expect.element(page.getByTestId(ids.chatHeaderSearchButton)).toBeVisible()
  expect(page.getByRole('menuitem', { name: '新建智能体', exact: true }).query()).toBeNull()
})

it('Lane B U22/U23/U24/U26: signed topic settings and real controls at 348px', async () => {
  settings.settings = { ...groupPolicy, id: 'topic' }
  settings.write.mockResolvedValue({ ...groupPolicy, id: 'topic', name: '改名后的话题' })
  const { host, onTogglePinned } = await mount('topic', 'details', true, 'zh-CN', 'light', false, undefined, laneBViewport, '手机端走查')
  const details = host.querySelector<HTMLElement>('[data-phone-details=topic]')!
  const header = host.querySelector<HTMLElement>('[data-phone-topic-settings-head]')!
  const back = header.querySelector<HTMLElement>('[data-phone-page-back]')!
  const backBox = back.getBoundingClientRect()
  const backGlyph = back.querySelector('svg')!.getBoundingClientRect()
  expect([header.offsetHeight, backBox.width, backBox.height, backBox.y + backBox.height / 2 - header.getBoundingClientRect().y]).toEqual([52, 44, 44, 26])
  expect(getComputedStyle(back, '::before').inset).toBe('4px')
  expect([backGlyph.width, backGlyph.height]).toEqual([20, 20])
  expect(getComputedStyle(details).paddingBlockStart).toBe('12px')
  const pageTop = header.getBoundingClientRect().y
  expect(['.gg-room-identity small', '.gg-room-section-heading'].map(selector =>
    details.querySelector(selector)!.getBoundingClientRect().y - pageTop)).toEqual([124, 284])
  const title = details.querySelector('[data-testid=group-name-display] > div > span')!
  expect(title.getBoundingClientRect().x).toBe(68)
  expect([getComputedStyle(title).textAlign, getComputedStyle(title).fontSize, getComputedStyle(title).lineHeight, getComputedStyle(title).fontWeight]).toEqual(['start', '15px', '20px', '600'])
  const edit = page.getByTestId('group-name-edit')
  const editRect = edit.element().getBoundingClientRect()
  expect([editRect.x, editRect.width, editRect.height, edit.element().querySelector('svg')!.getBoundingClientRect().width]).toEqual([299, 44, 44, 16])
  const row = details.querySelector<HTMLElement>('[data-testid=group-settings-members]')!
  // k-27, section-by-section from the top of the app (not including the native status bar).
  const at = (selector: string) => details.querySelector(selector)!.getBoundingClientRect().y - pageTop
  expect(at('.gg-phone-topic-members-head'), 'member row').toBe(144)
  expect(at('.gg-phone-topic-member-preview > li > :first-child'), 'first member avatar').toBe(196)
  expect(at('.gg-phone-topic-member-preview > li > span[title]'), 'first member name').toBe(232)
  expect(['li > :first-child', 'li > span[title]'].map(part => details.querySelector(`.gg-phone-topic-member-preview > ${part}`)!.getBoundingClientRect().x)).toEqual([20, 20])
  expect(at('.gg-room-notification > span'), 'notification label').toBe(318)
  expect(at('.gg-room-levels button'), 'first notification option').toBe(312)
  expect(at('.gg-room-pin > span'), 'pin label').toBe(366)
  expect(at('.gg-room-pin [data-slot=switch-track]'), 'pin track').toBe(367)
  const webhookRow = page.getByTestId('topic-settings-webhooks').element().getBoundingClientRect()
  expect(webhookRow.height).toBe(48)
  expect(webhookRow.y).toBeGreaterThanOrEqual(details.querySelector('.gg-room-pin')!.getBoundingClientRect().bottom)
  expect(at('.gg-phone-topic-leave'), 'leave tile').toBe(416 + webhookRow.height)
  // The group page's members row: the label on the text line, the + beside the count, the chevron at the row's end.
  expect(row.querySelector('.gg-room-row-label')!.getBoundingClientRect().x).toBe(20)
  const add = page.getByTestId('topic-add-members')
  const addRect = add.element().getBoundingClientRect()
  // The + stands 12 before the count (its own 8 and the row's 4); where that is depends on how wide this machine draws the digit.
  const count = document.createRange()
  count.selectNodeContents(row.querySelector('.gg-room-row-end')!.lastChild!)
  expect([count.getBoundingClientRect().x - addRect.right, addRect.width, addRect.height, add.element().querySelector('svg')!.getBoundingClientRect().width]).toEqual([12, 28, 28, 16])
  const pin = page.getByTestId(ids.chatDrawerPinSwitch)
  const trackElement = pin.element().querySelector('[data-slot=switch-track]')!
  const track = trackElement.getBoundingClientRect()
  const canvas = document.createElement('canvas').getContext('2d')!
  canvas.fillStyle = '#fff'
  canvas.fillRect(0, 0, 1, 1)
  canvas.fillStyle = getComputedStyle(trackElement).backgroundColor
  canvas.fillRect(0, 0, 1, 1)
  expect(Array.from(canvas.getImageData(0, 0, 1, 1).data)).toEqual([245, 245, 245, 255])
  const thumb = pin.element().querySelector('[data-slot=switch-thumb]')!
  expect([track.width, track.height, getComputedStyle(thumb).backgroundColor]).toEqual([32, 20, 'rgb(104, 105, 107)'])
  await expect.element(pin).toHaveAttribute('aria-checked', 'false')
  await captureLaneB('U22-U26-topic-settings')
  await pin.click()
  expect(onTogglePinned).toHaveBeenCalledWith(true)
  await edit.click()
  const input = page.getByPlaceholder(i18n.t('messaging:group.renamePlaceholderTopic'), { exact: true })
  await expect.element(input).toHaveValue('手机端走查')
  await input.fill('改名后的话题')
  await userEvent.keyboard('{Enter}')
  await expect.element(page.getByTestId('group-name-display')).toHaveTextContent('改名后的话题')
  expect(settings.write).toHaveBeenCalledWith('topic', { name: '改名后的话题' })
  await add.click()
  await expect.element(page.getByTestId('topic-invite-picker')).toBeVisible()
})

it('Lane B F42: keeps the phone text document and its file actions visible at narrow width', async () => {
  const { host } = await mountLaneB('group', 'textFile')
  const preview = host.querySelector('[data-testid="message-file-preview-panel"]')!
  const header = preview.querySelector('.gg-phone-file-head')!
  expect(header.querySelector('[data-testid="message-file-preview-meta"]')?.textContent).toContain('TXT')
  expect(header.querySelectorAll('button[data-phone-page-back]')).toHaveLength(1)
  expect(header.getBoundingClientRect().height).toBe(52)
  const fileBack = header.querySelector<HTMLElement>('button[data-phone-page-back]')!
  expect([fileBack.offsetWidth, fileBack.offsetHeight, getComputedStyle(fileBack, '::before').top]).toEqual([44, 44, '4px'])
  const downloads = page.getByRole('button', { name: '下载', exact: true })
  await expect.element(downloads).toBeVisible()
  for (const button of header.querySelectorAll('button')) {
    const position = button.getBoundingClientRect()
    expect(position.left).toBeGreaterThanOrEqual(0)
    expect(position.right).toBeLessThanOrEqual(window.innerWidth)
  }
  await captureLaneB('F42')
})

it('Lane B F19: renders real app picker rows and returns the exact app on activation', async () => {
  const { onOpenApp, onCloseApps } = await mountLaneB('group', 'apps')
  const apps = page.getByTestId(ids.chatAppsPicker)
  await expect.element(apps.getByTestId('chat-apps-open').nth(1)).toBeVisible()
  const frame = page.getByTestId('chat-apps-phone-sheet')
  expect(frame.element().querySelector('.gg-phone-sheet-drag-handle')).not.toBeNull()
  await expect.element(frame).toHaveFocus()
  await captureLaneB('F19')
  await userEvent.keyboard('{Tab}')
  await expect.element(frame).not.toHaveFocus()
  expect(apps.element().contains(document.activeElement)).toBe(true)
  await apps.getByText('示例文件', { exact: true }).click()
  expect(onOpenApp).toHaveBeenCalledWith(expect.objectContaining({ extensionId: 'files-fixture' }))
  expect(onCloseApps).toHaveBeenCalledOnce()
})

it('Lane B F26: an empty phone topic shows its attributed source without adding a message row', async () => {
  topicOriginFixture.enabled = true
  const { host } = await mount('topic', 'empty', true, 'zh-CN', 'light', false, undefined, { width: 348, height: 694 })
  const origin = page.getByTestId('phone-topic-origin')
  // One grey line, "sender：text", 28 high; the whole line is the button back to the original message.
  await expect.element(origin).toHaveTextContent('来源作者：来源原文')
  expect(origin.element().getBoundingClientRect().height).toBe(28)
  const open = origin.element().querySelector('button')!
  expect(open.title).toBe('跳到原消息')
  expect(getComputedStyle(open.querySelector('.gg-one-line-quote-text')!).whiteSpace).toBe('nowrap')
  expect(host.querySelectorAll('[data-msg-id]')).toHaveLength(0)
  await captureLaneB('F26-source')
})

it('a phone topic with replies draws its original message as the first item of the list, scrolling with it', async () => {
  topicOriginFixture.enabled = true
  const { host } = await mount('topic', 'messages', true, 'zh-CN', 'light', false, undefined, { width: 348, height: 694 })
  await until('the original message is drawn', () => host.querySelector('[data-testid="phone-topic-origin"]') !== null)
  const origin = host.querySelector<HTMLElement>('[data-testid="phone-topic-origin"]')!
  const flow = host.querySelector('[data-message-list-flow]')!
  // It is a row of the list, not a card pinned over it: before the first message, inside the same scroller.
  expect(origin.parentElement).toBe(flow)
  expect(origin.compareDocumentPosition(flow.querySelector('[data-msg-id="text-0"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // In the message flow, in normal flow: the list's own scrolling carries it away; nothing holds it on screen.
  expect(flow.parentElement!.getAttribute('data-testid')).toBe(ids.chatMessageList)
  expect(getComputedStyle(origin).position).toBe('static')
  await captureLaneB('topic-origin-in-list')
})

// The original message is read over the network and drawn again after a reconnect, so it often comes in after the list has
// settled. It is the topic's first item: a reader at the very start of the topic is shown it coming in above them.
async function lateTopicOrigin(top: number) {
  topicOriginFixture.enabled = true
  let arrive!: () => void
  topicOriginFixture.arrives = new Promise(resolve => { arrive = resolve })
  const { host } = await mount('topic', 'messages', true, 'zh-CN', 'light', false, undefined, { width: 348, height: 150 })
  const scroller = host.querySelector<HTMLElement>(`[data-testid="${ids.chatMessageList}"]`)!
  // Short enough a page that the topic scrolls, and the reader is further from its end than the list's 80 px of "at the
  // end", where it follows new content down.
  expect(scroller.scrollHeight - scroller.clientHeight - top).toBeGreaterThan(80)
  // The list settles its landing over a few frames: place the reader once it holds.
  await until(`the reader is ${top} px into the topic`, () => {
    if (scroller.scrollTop !== top) scroller.scrollTop = top
    return scroller.scrollTop === top
  })
  await new Promise(requestAnimationFrame)
  await new Promise(requestAnimationFrame)
  expect(scroller.scrollTop).toBe(top)
  const reading = host.querySelector<HTMLElement>('[data-msg-id="text-5"]')!
  const before = reading.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  arrive()
  await until('the original message is drawn', () => host.querySelector('[data-testid="phone-topic-origin"]') !== null)
  await new Promise(requestAnimationFrame)
  const origin = host.querySelector<HTMLElement>('[data-testid="phone-topic-origin"]')!
  expect(origin.getBoundingClientRect().height).toBeGreaterThan(0)
  return { scroller, origin, moved: reading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - before }
}

it('a phone topic\'s original message arriving late shows above a reader at the start of the topic', async () => {
  const { scroller, origin } = await lateTopicOrigin(0)
  expect(scroller.scrollTop).toBe(0)
  const view = scroller.getBoundingClientRect(), card = origin.getBoundingClientRect()
  expect(card.top).toBeGreaterThanOrEqual(view.top)
  expect(card.top).toBeLessThan(view.bottom)
})

it('Lane B F26/F33: shows topic action and switches the real menu to More and back', async () => {
  const { host } = await mountLaneB('group', 'messages')
  const target = host.querySelector<HTMLElement>('[data-msg-id="text-0"] [data-testid="message-bubble-action-target"]')!
  await userEvent.click(target, { button: 'right' })
  const menu = page.getByTestId('message-action-menu')
  await expect.element(menu.getByTestId('message-action-openTopic')).toBeVisible()
  await captureLaneB('F26')
  await menu.getByTestId('message-action-more').click()
  await expect.element(menu.getByTestId('message-action-more-back')).toBeVisible()
  await expect.element(menu.getByTestId('message-action-select')).toBeVisible()
  for (const action of ['message-action-more-back', 'message-action-select']) {
    const typography = getComputedStyle(menu.getByTestId(action).element().querySelector('.gg-menu-item-label')!)
    expect([typography.fontSize, typography.fontWeight], 'the text of every other phone menu').toEqual(['16px', '400'])
  }
  await captureLaneB('F33')
  await menu.getByTestId('message-action-more-back').click()
  await expect.element(menu.getByTestId('message-action-openTopic')).toBeVisible()
})

// 「已选 0 条」: the menu's press rose through the portal to the row it had just ticked, and unticked it.
it('phone: 「多选」 from the long-press menu starts with that message picked', async () => {
  const { host } = await mountLaneB('group', 'messages')
  const target = host.querySelector<HTMLElement>('[data-msg-id="text-0"] [data-testid="message-bubble-action-target"]')!
  await userEvent.click(target, { button: 'right' })
  const menu = page.getByTestId('message-action-menu')
  await menu.getByTestId('message-action-more').click()
  await menu.getByTestId('message-action-select').click()
  await expect.element(page.getByTestId('message-select-bar')).toHaveTextContent('已选 1 条')
  expect(host.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(1)
  // The read circle of my own message would read as an unticked box; the fixture has no receipts, so one is put in a row.
  const receipt = document.createElement('button')
  receipt.dataset.testid = 'message-read-receipt'
  host.querySelector('[data-message-select-row] [data-select-body]')!.append(receipt)
  expect(getComputedStyle(receipt).visibility).toBe('hidden')
})

it('Lane B F31: shows quick reactions without moving the selected outgoing message out of view', async () => {
  const { host } = await mountLaneB('group', 'messages')
  const target = host.querySelector<HTMLElement>('[data-msg-id="text-5"] [data-testid="message-bubble-action-target"]')!
  await userEvent.click(target, { button: 'right' })
  await until('quick reactions laid out', () => !!document.querySelector('.gg-phone-menu-reactions button'))
  const reactions = document.querySelector('.gg-phone-menu-reactions')!.getBoundingClientRect()
  expect(reactions.left).toBeGreaterThanOrEqual(0)
  expect(reactions.right).toBeLessThanOrEqual(window.innerWidth)
  await captureLaneB('F31')
})

it('Lane B F20: shows permitted invite actions and keeps existing members locked', async () => {
  settings.settings = { ...groupPolicy, public_id: 7, join_token: '0123456789abcdef0123456789abcdef' }
  await mountLaneB('group', 'invite')
  const picker = page.getByTestId('member-picker')
  await expect.element(picker.getByTestId('group-invite-copy-link')).toBeVisible()
  await expect.element(picker.getByTestId('group-invite-qr')).toBeVisible()
  await expect.element(picker.getByRole('combobox')).toBeVisible()
  await expect.element(page.getByTestId('group-add-members-sheet')).toHaveFocus()
  const copy = picker.getByTestId('group-invite-copy-link').element()
  expect(getComputedStyle(copy).flexDirection).toBe('row')
  expect(picker.element().querySelector('[data-slot="search-field"] > svg')!.getBoundingClientRect().width).toBe(0)
  expect(picker.element().querySelectorAll('.gg-phone-bottom-sheet-header')).toHaveLength(1)
  expect(picker.element().querySelector('.gg-phone-sheet-drag-handle')).not.toBeNull()
  await captureLaneB('F20')
  await picker.getByRole('combobox').fill('已在群里')
  const member = picker.getByRole('option', { name: /已在群里的样例成员/ })
  await expect.element(member).toHaveAttribute('aria-disabled', 'true')
  await expect.element(member).toHaveAttribute('aria-selected', 'true')
  const row = member.element()
  expectSignedPhoneRowTitle(row)
  const marker = row.querySelector(".gg-list-row-leading > span:first-child[aria-hidden='true']")!.getBoundingClientRect()
  const title = row.querySelector('.gg-list-row-title')!.getBoundingClientRect()
  expect(marker.left).toBeGreaterThanOrEqual(title.right)
  expect(marker.right).toBeLessThanOrEqual(row.getBoundingClientRect().right)
})

it('Lane B F20: does not expose an invitation link when disabled', async () => {
  settings.settings = { ...groupPolicy, public_id: 7, join_token: '0123456789abcdef0123456789abcdef', invite_link_enabled: false }
  await mountLaneB('group', 'invite')
  await expect.element(page.getByTestId('group-invite-copy-link')).not.toBeInTheDocument()
  await expect.element(page.getByTestId('group-invite-qr')).not.toBeInTheDocument()
})

it('Lane B F32: selects several recipients and opens the real forwarding confirmation', async () => {
  await mountLaneB('group', 'forward')
  const sheet = page.getByTestId('forward-message-dialog')
  await expect.element(sheet).toHaveFocus()
  const destination = sheet.getByRole('option', { name: /布局交流/ })
  await expect.element(destination).toBeVisible()
  expectSignedPhoneRowTitle(destination.element())
  const picker = sheet.element().querySelector('.gg-phone-forward-picker')!
  expect(picker).not.toBeNull()
  expect(picker.querySelector('[data-slot="search-field"] > svg')!.getBoundingClientRect().width).toBe(0)
  const field = picker.querySelector<HTMLElement>('[data-slot="search-field"]')!
  const fieldBox = field.getBoundingClientRect()
  const pickerBox = picker.getBoundingClientRect()
  expect(pickerBox.right - fieldBox.right).toBeCloseTo(fieldBox.left - pickerBox.left, 0)
  expect(field.querySelector('button')).toBeNull()
  await expect.element(sheet.getByRole('option', { name: /转发的样例话题/ })).toBeVisible()
  const topicRow = sheet.element().querySelector('[data-pick-row="target-topic"]')!
  expect(topicRow.querySelector('.gg-list-row-subtitle')?.textContent).toBe('设计组')
  await captureLaneB('F32')
  await sheet.getByTestId('forward-several').click()
  await sheet.getByRole('option', { name: /布局交流/ }).click()
  await sheet.getByRole('option', { name: /样例讨论/ }).click()
  await sheet.getByTestId('forward-message-dialog-action').click()
  await expect.element(page.getByTestId('forward-send')).toBeVisible()
})

it.each([
  ['target-long-a', '年度财务计划讨论组甲'],
  ['target-long-b', '年度财务计划讨论组乙'],
])('Lane B F32: shows the final distinguishing character for %s before sending', async (id, name) => {
  await mountLaneB('group', 'forward')
  const picker = page.getByTestId('forward-message-dialog')
  await expect.element(picker).toBeVisible()
  const destination = page.elementLocator(picker.element().querySelector(`[data-pick-row="${id}"]`)!)
  await expect.element(destination).toHaveAttribute('role', 'option')
  await destination.getByText(name, { exact: true }).click()
  const confirm = page.getByTestId('forward-confirm')
  await expect.element(confirm).toHaveFocus()
  const label = confirm.getByText(name, { exact: true })
  await expect.element(label).toBeVisible()
  await expect.element(confirm.getByTestId('forward-send')).toBeEnabled()
  const row = confirm.element().querySelector(`[data-forward-to="${id}"]`)
  expect(row?.contains(label.element())).toBe(true)
  const textNode = label.element().firstChild!
  const suffix = document.createRange()
  suffix.setStart(textNode, name.length - 1)
  suffix.setEnd(textNode, name.length)
  const glyph = suffix.getBoundingClientRect()
  expect(glyph.width).toBeGreaterThan(0)
  expect(glyph.right).toBeLessThanOrEqual(label.element().getBoundingClientRect().right)
  expect(glyph.right).toBeLessThanOrEqual(confirm.element().getBoundingClientRect().right)
})

it('Lane B F35: exposes failure recovery without losing the status label', async () => {
  const { host } = await mountLaneB('group', 'failure')
  const trigger = page.getByTestId('message-send-failed')
  await expect.element(trigger).toBeVisible()
  expect(getComputedStyle(trigger.element()).flexDirection).toBe('column')
  const bubble = host.querySelector('[data-msg-id="text-5"]')!
  expect(bubble.textContent).toContain('十点见。')
  const failed = bubble.querySelector('[data-phone-send-failed]')!
  expect(getComputedStyle(failed).backgroundColor).toBe('rgba(0, 0, 0, 0)')
  expect(bubble.querySelector('[data-profile-member-id]')).toBeNull()
  await captureLaneB('F35')
  await trigger.click()
  await expect.element(page.getByTestId('message-send-retry')).toBeVisible()
  await expect.element(page.getByTestId('message-send-discard')).toBeVisible()
})

it('Lane B F36: keeps the unread section reachable with a 14-reader roster', async () => {
  await mountLaneB('group', 'receipt')
  await page.getByTestId('message-read-receipt').click()
  const panel = page.getByTestId('message-read-receipt-panel')
  await expect.element(panel.getByText('样例成员 1', { exact: true })).toBeVisible()
  await captureLaneB('F36')
  const scroller = panel.element().firstElementChild!
  scroller.scrollTop = scroller.scrollHeight
  await expect.element(panel.getByText('样例成员 16', { exact: true })).toBeVisible()
  await page.getByTestId('message-read-receipt').click()
  await expect.element(panel).not.toBeInTheDocument()
})

it('Lane B F36: shows the all-read count without an unread section', async () => {
  await mountLaneB('group', 'allReadReceipt')
  await page.getByTestId('message-read-receipt').click()
  const panel = page.getByTestId('message-read-receipt-panel')
  await expect.element(panel.getByText(i18n.t('messaging:message.receipt.allRead'), { exact: true })).toBeVisible()
  await expect.element(panel.getByText(i18n.t('messaging:message.unread'), { exact: true })).not.toBeInTheDocument()
  await expect.element(panel.getByText('14', { exact: true })).toBeVisible()
})

it('Lane B F37: opens the existing scoped conversation search', async () => {
  await mountLaneB('group', 'search')
  await page.getByTestId(ids.chatHeaderMoreButton).click()
  await page.getByTestId(ids.chatHeaderSearchButton).click()
  await expect.element(page.getByTestId('global-search-input')).toBeVisible()
  const panel = '[data-phone-message-search] [data-testid="global-search"]'
  expect(document.querySelector(`${panel}[data-global-search-scope="conversation"]`)).toBeTruthy()
  // In one conversation: its member and date conditions, then the types; no who/where, they are already answered.
  expect([...document.querySelectorAll<HTMLElement>(`${panel} [data-quick]`)].map(button => button.dataset.quick))
    .toEqual(['member', 'date', 'media', 'file', 'link', 'mention', 'starred'])
  await captureLaneB('F37')
  const removeChip = document.querySelector<HTMLElement>(`${panel} > :first-child > div > span button[aria-label]`)!
  await userEvent.click(removeChip)
  await until('searching everywhere once the scope chip is gone', () => !!document.querySelector(`${panel}[data-global-search-scope="everywhere"]`))
  await expect.element(page.getByTestId('global-search-input')).toBeVisible()
})

it('Lane B F43: rotates a right-facing image arrow upward from the phone toolbar', async () => {
  await mountLaneB('group', 'gallery')
  await page.getByRole('button', { name: '打开单张样图' }).click()
  await until('single-image viewer opening finished', () => Array.from(document.querySelectorAll<HTMLElement>('.gg-image-viewer .pswp__item')).filter(item => item.style.display === 'block').length >= 2)
  const image = page.getByTestId(ids.imagePreviewImage)
  await expect.element(image).toBeVisible()
  const rotate = page.getByRole('toolbar').getByRole('button', { name: i18n.t('main:shell.imagePreview.rotate'), exact: true })
  await expect.element(rotate).toBeEnabled()
  expect(rotate.element().querySelector('svg path')?.getAttribute('d')).toBe('M4 4v6h6 M4 10a8 8 0 1 1 2 8')
  const pixels = image.element()
  const orientation = () => new DOMMatrixReadOnly(getComputedStyle(pixels).transform === 'none' ? undefined : getComputedStyle(pixels).transform)
  const { width, height } = pixels.getBoundingClientRect()
  expect(width).toBeGreaterThan(height)
  expect(orientation().transformPoint(new DOMPoint(310, 130)).x).toBeGreaterThan(orientation().transformPoint(new DOMPoint(80, 130)).x)
  await rotate.click()
  await until('the displayed image receives the turn', () => getComputedStyle(pixels).transform !== 'none')
  const tail = orientation().transformPoint(new DOMPoint(80, 130))
  const tip = orientation().transformPoint(new DOMPoint(310, 130))
  expect(tip.x).toBeCloseTo(tail.x)
  expect(tip.y).toBeLessThan(tail.y)
  const turned = pixels.getBoundingClientRect()
  expect(turned.height).toBeGreaterThan(turned.width)
  await page.getByTestId(ids.imagePreviewClose).click()
  await expect.element(image).not.toBeInTheDocument()
})

it('Lane B F43: fits the image controls and opens the existing gallery', async () => {
  await mountLaneB('group', 'gallery')
  await page.getByRole('button', { name: '打开样图' }).click()
  const edit = page.getByTestId('image-preview-edit')
  await expect.element(edit).toBeVisible()
  await until('synthetic image painted', () => Array.from(document.querySelectorAll<HTMLImageElement>('.pswp__img')).some(image => image.complete && image.naturalWidth > 0))
  const gallery = page.getByRole('toolbar').getByRole('button', { name: i18n.t('main:shell.imagePreview.thumbnails'), exact: true })
  await expect.element(gallery).toBeVisible()
  const stage = document.querySelector('.gg-image-viewer[data-phone-image-viewer] .pswp__bg')!
  expect(getComputedStyle(stage).backgroundColor).toBe('rgb(0, 0, 0)')
  const glyph = gallery.element().querySelector('svg')!.getBoundingClientRect()
  expect([glyph.width, glyph.height]).toEqual([20, 24])
  await captureLaneB('F43')
  await gallery.click()
  expect(document.querySelectorAll('.gg-image-viewer__gallery button')).toHaveLength(2)
  await until('image viewer opening finished', () => Array.from(document.querySelectorAll<HTMLElement>('.gg-image-viewer .pswp__item')).filter(item => item.style.display === 'block').length >= 2)
  await page.getByTestId(ids.imagePreviewClose).click()
  await expect.element(edit).not.toBeInTheDocument()
  await page.getByRole('button', { name: '打开单张样图' }).click()
  await expect.element(edit).toBeVisible()
  await expect.element(gallery).not.toBeInTheDocument()
  // PhotoSwipe ignores close while opening; its non-current holders appear at openingAnimationEnd, even for a single photo.
  await until('single-image viewer opening finished', () => Array.from(document.querySelectorAll<HTMLElement>('.gg-image-viewer .pswp__item')).filter(item => item.style.display === 'block').length >= 2)
  await page.getByTestId(ids.imagePreviewClose).click()
  await expect.element(edit).not.toBeInTheDocument()
})

it('Lane B F24/F25: shows the active-agent menu and opens its mobile profile separately', async () => {
  settings.settings = groupPolicy
  const { host } = await mount('group', 'details', true, 'zh-CN', 'light', true, undefined, laneBViewport)
  const row = host.querySelector<HTMLElement>('[data-member-row="profile-fixture-agent"]')!
  expect(row).toBeTruthy()
  expectSignedPhoneRowTitle(row)
  const owner = host.querySelector('[data-member-row="user-1"]')!
  const ownerRole = owner.querySelector('[data-member-role="user-1"]')!
  expect(ownerRole.getBoundingClientRect().top).toBeGreaterThan(owner.querySelector('[data-member-name="user-1"]')!.getBoundingClientRect().top)
  const manage = i18n.t('messaging:group.memberList.manage', { name: '布局验收智能体' })
  await page.getByRole('button', { name: manage, exact: true }).click()
  const menu = page.getByRole('menu', { name: manage, exact: true })
  await expect.element(menu.getByRole('menuitem', { name: i18n.t('messaging:group.memberList.setPassive') })).toBeVisible()
  await captureLaneB('F24')
  await userEvent.keyboard('{Escape}')
  await expect.element(menu).not.toBeInTheDocument()
  await userEvent.click(row.querySelector<HTMLElement>('[data-member-name="profile-fixture-agent"]')!)
  const profile = page.getByTestId('group-member-profile-menu')
  await expect.element(profile.getByText('布局验收智能体', { exact: true })).toBeVisible()
  await expect.element(profile).toHaveFocus()
  const meta = profile.element().querySelector('[data-profile-agent-meta]')!
  expect(getComputedStyle(meta).lineHeight).toBe('16px')
  await captureLaneB('F25')
  await profile.getByRole('banner').getByRole('button', { name: i18n.t('common:dialog.close'), exact: true }).click()
  await expect.element(profile).not.toBeInTheDocument()
})

it('Lane B F25: opens the card of the other synthetic message sender', async () => {
  const { host } = await mountLaneB('group', 'messages')
  await until('the other sender avatar is rendered', () => !!host.querySelector(`[data-msg-id="text-0"] [data-testid="${ids.messageAvatarProfileButton}"]`))
  const avatar = host.querySelector<HTMLElement>(`[data-msg-id="text-0"] [data-testid="${ids.messageAvatarProfileButton}"]`)!
  await userEvent.click(avatar)
  const card = page.getByTestId(ids.messageAvatarProfileMenu)
  await expect.element(card).toHaveFocus()
  await expect.element(card.getByText('Alex', { exact: true })).toBeVisible()
  await captureLaneB('F25-sender')
})

it('Lane B F30: the browser fallback selects message words, not the whole conversation', async () => {
  const { host } = await mountLaneB('group', 'messages')
  const words = host.querySelector<HTMLElement>('[data-msg-id="text-0"] .gg-md')!
  await userEvent.click(words, { button: 'right', position: { x: 12, y: 8 } })
  await page.getByTestId('message-action-selectText').click()
  await until('message text selection', () => Boolean(window.getSelection()?.toString()))
  const selection = window.getSelection()!
  expect(words.contains(selection.anchorNode) && words.contains(selection.focusNode)).toBe(true)
})
