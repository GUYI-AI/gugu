import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { observer } from 'mobx-react-lite'
import { usePhoneSessionSidebar } from '@/mobile/chat/usePhoneSessionSidebar'
import { PhoneSessionSidebarControls } from '@/mobile/chat/PhoneSessionSidebarControls'
import { SessionConversation } from '@/components/session-watch/SessionConversation'
import { loadChatUi } from '@renderer/lib/chat/chat-transcript'
import { emptyAgentWatchTimeline } from '@/components/session-watch/agent-watch-store'
import { AgentWatchScreen } from '@/components/session-watch/AgentWatchChrome'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import { DeviceOfflineHelp } from '@/components/connection/DeviceOfflineHelp'
import { followRendererSession } from '@/lib/replica'
import '@/components/session-watch/agent-watch.css'
import '@/components/session-watch/phone-conversation.css'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@renderer/index.css'
import { PhoneComposerControlRow } from '@/mobile/composer/PhoneComposerControls'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { publishDirectoryDevices, updateDeviceSessions, removeDeviceSessions } from '@/session/renderer/lib/remote-sessions/session-directory'
import { publishChatSummaries } from '@/lib/chatSummariesBridge'
import { installOwnedAgentEntry } from '@/lib/ownedAgentConversation'
import { APP_SHOW_SESSION_EVENT } from '@/session/shared/extensions/app-runtime-protocol'
import { OPEN_LINK_TARGET, type LinkNavigation } from '@/lib/guguLinks'
import { setPhoneHostLoader } from '@/lib/phoneHost'
import type { SessionpageAdvertisedCommand, SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { ChatItem, TopicSummary } from '@gugu/core/shared/types/chat'
import { chat, device, createReactHarness, displayIdentity, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

beforeAll(async () => {
  await loadChatUi()
})

const actions = vi.hoisted(() => ({ commandRead: vi.fn(), scanSkills: vi.fn(),
  advertised: undefined as SessionpageAdvertisedCommand[] | undefined, offline: false, sourceDraft: undefined as { text: string } | undefined,
  efforts: undefined as Record<string, { name: string }> | undefined, prompts: [] as { id: string; title: string; prompt: string }[], promptOverrides: {},
  pickModel: vi.fn(), send: vi.fn(), reloadTopics: vi.fn(), pinChat: vi.fn<(chatId: string, pinned: boolean) => Promise<void>>().mockResolvedValue(undefined), topics: null as TopicSummary[] | null, topicError: null as string | null }))
// The renderer entry registers how the phone's App host is loaded; this page is mounted without that entry.
setPhoneHostLoader(() => import('@/components/appSlot/phoneAppHost'))
vi.mock('@/hooks/useTopics', async original => ({ ...(await original<object>()), useTopicsOfChat: () => ({ topics: actions.topics, loading: actions.topics === null && actions.topicError === null, error: actions.topicError, reload: actions.reloadTopics }) }))
vi.mock('@/components/chat/useConversationOptions', () => ({ useConversationOptions: () => ({ props: {
  modelOptions: { glm: { name: '咕咕 GLM-5.3' }, luna: { name: '咕咕 GPT-6 Luna' } }, selectedModel: 'glm', onModelChange: actions.pickModel,
  effortOptions: actions.efforts, onEffortChange: () => {},
}, confirmation: null, steers: false }) }))
vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({
  usePromptLibrary: () => ({ value: actions.prompts, overrides: actions.promptOverrides }),
}))
vi.mock('@/components/session-watch/sessionTimelineClient', async original => ({
  ...(await original<object>()),
  conversationOptionClient: () => ({
    read: async (options: unknown) => {
      actions.commandRead(options)
      return { advertisedCommands: actions.advertised }
    },
  }),
}))
vi.mock('@/components/session-watch/sessionpage-rpc', async original => {
  const real = await original<typeof import('@/components/session-watch/sessionpage-rpc')>()
  return { ...real, machineRpc: (...args: Parameters<typeof real.machineRpc>) => {
    const rpc = real.machineRpc(...args)
    return { ...rpc, sessionTimeline: { ...rpc.sessionTimeline, sessionCreateSkills: async (input: unknown) => { actions.scanSkills(input); return { ok: true, value: { skills: [{ id: '/native/review/SKILL.md', name: '代码检查', description: '检查当前改动' }] } } } } }
  } }
})
let harness: ReturnType<typeof createReactHarness>|undefined
let dispose: (()=>void)|undefined
const sessions=[
 {conversationId:'room-task',title:'群里的验收任务',agent:{userId:'room-agent'},bornInChatId:'room'},
 {conversationId:'solo',title:'独立智能体',agent:{userId:'solo-agent'}},
 {conversationId:'child',title:'排版子智能体',agent:{userId:'child-agent'},parentConversationId:'solo'},
 {conversationId:'other',title:'别处的任务',agent:{userId:'other-agent'}},
].map(session=>({...session,projectId:'workspace',harness:'codex',runtime:'acp',agentStatus:'idle'} as SessionpageSessionSummary))
const Controls = observer((props: { sessionId: string; entry: string | null }) => <PhoneSessionSidebarControls sidebar={usePhoneSessionSidebar(props)} />)
const Conversation = observer((props: {sessionId: string; entry: string | null}) => {
 const sidebar = usePhoneSessionSidebar(props)
 return <AgentWatchScreen title="验收任务" testId="existing-review" bodyFill
  subtitle={actions.offline && <ConnectionStatus state="device_offline" lastSeenAt={new Date(Date.now() - 2 * 60 * 60 * 1_000).toISOString()} testId="agent-watch-connection-status" />}>
  {actions.offline && <DeviceOfflineHelp name="测试设备" />}
  <SessionConversation
  timeline={emptyAgentWatchTimeline()} deviceId="qa-device" sessionId={props.sessionId} agentName="Codex" harness="codex" nativeRecord sessionRuntime="acp" hostReachable={!actions.offline} draft={actions.sourceDraft}
  respondingItemId={null} onRespond={vi.fn()} onSend={actions.send} agentWorking={false} onStop={vi.fn()} stopping={false} onLoadOlder={vi.fn()}
  composerControls={(modelControl, model) => <PhoneSessionSidebarControls settingsHost={props.sessionId === 'solo' ? null : undefined} sidebar={sidebar} modelControl={modelControl} model={model} />}
 /></AgentWatchScreen>
})
async function mount(sessionId:string,entry:string|null,full=false,width=390,theme:'light'|'dark'='dark', topicMemberships: ChatItem[] = [], isolatedSlashRun = false, height = 844, identitiesById: Record<string, ReturnType<typeof displayIdentity>> = {}){
 const account = isolatedSlashRun ? `q477:${crypto.randomUUID()}` : 'owner'
 followRendererSession('SIGNED_IN', account)
 await page.viewport(width,height);document.documentElement.dataset.theme=theme;document.documentElement.setAttribute('data-phone-shell','');setLocalePreference('zh-CN')
 const chats=[chat({id:'room',kind:'group',name:'手机验收群'}),chat({id:'solo-chat',kind:'dm',peer_user_id:'solo-agent',name:'独立智能体'}), ...topicMemberships]
 publishChatSummaries(chats);dispose=installOwnedAgentEntry({open:()=>false,owns:()=>true})
 publishDirectoryDevices([device('qa-device',[],{is_online:!actions.offline})]);updateDeviceSessions('qa-device',{projects:[{id:'workspace',name:'Tasks',path:'',kind:'workspace'}],sessions,cached:false,loading:false,error:null})
 // The production full screen already supplies its body inset; only isolated controls need a fixture inset.
 harness=createReactHarness();Object.assign(harness.container.style,{position:'fixed',inset:'0',display:'flex',flexDirection:'column',justifyContent:'flex-end',padding:full?'0':'16px'})
 await renderWithAppProviders(harness,<LocalizationProvider><SessionUiTheme theme={theme}><>{full ? <Conversation sessionId={sessionId} entry={entry}/> : <><Controls sessionId={sessionId} entry={entry}/><PhoneComposerControlRow><span>输入消息</span></PhoneComposerControlRow></>}</></SessionUiTheme></LocalizationProvider>,{auth:{id:account},chat:{chats,identitiesById,pinChat:actions.pinChat},contacts:{contacts:[]}})
}
afterEach(()=>{actions.commandRead.mockClear();actions.scanSkills.mockClear();actions.advertised=undefined;actions.efforts=undefined;actions.offline=false;actions.sourceDraft=undefined;actions.prompts=[];actions.pickModel.mockClear();actions.send.mockClear();actions.reloadTopics.mockClear();actions.pinChat.mockClear();actions.topics=null;actions.topicError=null;harness?.cleanup();dispose?.();removeDeviceSessions('qa-device');publishDirectoryDevices([]);document.documentElement.removeAttribute('data-phone-shell')})
// Topics and agents open the room's bottom drawer (PhoneRoomMenu), the shared menu: as wide as the page and flush
// with its bottom, whichever control opened it.
async function expectRoomDrawer(trigger: 'phone-room-topics' | 'phone-room-agents') {
 const panel=document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"]')!
 const button=document.querySelector<HTMLElement>(`[data-testid="${trigger}"]`)!
 // Before the starting style is removed, Chromium can report no animations but still scale the card to .96.
 await waitForEntranceSettled(panel)
 expect(panel.getAttribute('role')).toBe('menu')
 expect(button.getAttribute('aria-expanded')).toBe('true')
 const box=panel.getBoundingClientRect()
 expect([box.left,box.right]).toEqual([0,window.innerWidth])
 expect(box.bottom).toBeCloseTo(window.innerHeight,0)
}
it('a group-entered task lists the same resident sessions and preserves the group entry when switching',async()=>{
 await mount('room-task','chat:room');await page.getByTestId('phone-room-agents').click()
 await expect.element(page.getByTestId('phone-sidebar-agent')).toHaveTextContent('群里的验收任务')
 await expectRoomDrawer('phone-room-agents')
 expect(document.querySelectorAll('[data-testid="phone-sidebar-agent"]')).toHaveLength(1)
 const opened: unknown[]=[];const capture=(event:Event)=>opened.push((event as CustomEvent).detail);window.addEventListener(APP_SHOW_SESSION_EVENT,capture)
 try { await page.getByTestId('phone-sidebar-agent').click();expect(opened).toEqual([expect.objectContaining({innerSidebarEntry:'chat:room',session:expect.objectContaining({conversationId:'room-task'})})]) } finally {window.removeEventListener(APP_SHOW_SESSION_EVENT,capture)}
})
it('a standalone Agent omits Topics and lists only its children',async()=>{
 await mount('solo',null);await until('standalone anchor',()=>!!document.querySelector('[data-anchor-kind="agent"]'))
 expect(document.querySelector('[data-testid="phone-room-topics"]')).toBeNull();await page.getByTestId('phone-room-agents').click()
 await expect.element(page.getByTestId('phone-sidebar-agent')).toHaveTextContent('排版子智能体');expect(document.querySelectorAll('[data-testid="phone-sidebar-agent"]')).toHaveLength(1)
})
it('an existing room task opens the Topics drawer and dispatches the actual topic id',async()=>{
 const topic:TopicSummary={chat_id:'long-room-topic',name:'这是一个必须在菜单里完整显示而不是铺到输入框菜单栏里的话题名称',source_message_id:'topic-anchor',creator_user_id:'owner',last_message_at:null,message_count:3,participant_count:2,is_participant:true}
 actions.topics=[topic]
 await mount('room-task','chat:room',true,390,'dark',[chat({id:topic.chat_id,kind:'topic',source_chat_id:'room',name:topic.name,is_pinned:true})])
 await vi.waitFor(()=>{
  const button=harness!.container.querySelector<HTMLElement>('[data-testid="phone-room-topics"]')
  expect(button,harness!.container.innerHTML).not.toBeNull()
  expect(button!.getBoundingClientRect().width).toBeGreaterThan(0)
  expect(button!.getBoundingClientRect().height).toBeGreaterThan(0)
 },{timeout:10000})
 const trigger=harness!.container.querySelector<HTMLButtonElement>('[data-testid="phone-room-topics"]')!
 expect(trigger.getAttribute('aria-label')).toContain('话题')
 expect(trigger.getAttribute('aria-expanded')).toBe('false')
 expect(trigger.querySelectorAll('svg')).toHaveLength(1)
 const box=trigger.getBoundingClientRect(),icon=trigger.querySelector('svg')!.getBoundingClientRect()
 await page.elementLocator(trigger).click({position:{x:icon.left+icon.width/2-box.left,y:icon.top+icon.height/2-box.top}})
 await vi.waitFor(()=>{
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(document.querySelector(`[data-testid="phone-room-controls-sheet"] [data-topic-id="${topic.chat_id}"]`)?.textContent).toContain(topic.name)
 },{timeout:10000})
 await expectRoomDrawer('phone-room-topics')
 const panel=document.querySelector<HTMLElement>('[data-testid="phone-room-controls-sheet"]')!
 // One topic: the desktop menu's row, one line, cut inside the menu; no search over a short list, no pin button: the only
 // buttons are the shared sheet header's grip and Close.
 const row=panel.querySelector<HTMLElement>(`[data-topic-id="${topic.chat_id}"]`)!
 expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(panel.getBoundingClientRect().right)
 expect(row.getBoundingClientRect().height).toBeLessThanOrEqual(48)
 expect(panel.querySelector('input')).toBeNull()
 expect([...panel.querySelectorAll('button')].map(button=>button.getAttribute('aria-label'))).toEqual(['关闭面板', '关闭'])
 const opened: LinkNavigation['target'][]=[]
 const capture=(event:Event)=>{
  event.preventDefault()
  const detail=(event as CustomEvent<LinkNavigation>).detail
  opened.push(detail.target)
  detail.resolve()
 }
 window.addEventListener(OPEN_LINK_TARGET,capture)
 try {
  // A long press on the row opens its menu; the topic is pinned, so the menu unpins it.
  const at={bubbles:true,pointerType:'touch',clientX:row.getBoundingClientRect().left+40,clientY:row.getBoundingClientRect().top+20}
  row.dispatchEvent(new PointerEvent('pointerdown',at))
  await until('the row menu',()=>!!document.querySelector('[data-testid="conversation-row-pin"]'))
  row.dispatchEvent(new PointerEvent('pointerup',at))
  expect(document.querySelector('[data-testid="conversation-row-pin"]')!.textContent).toBe('取消置顶')
  await userEvent.click(document.querySelector('[data-testid="conversation-row-pin"]')!)
  expect(actions.pinChat.mock.calls).toEqual([[topic.chat_id,false]])
  expect(opened).toEqual([])
  await userEvent.click(document.querySelector(`[data-topic-id="${topic.chat_id}"]`)!)
  await vi.waitFor(()=>expect(opened).toEqual([{kind:'chat',chatId:topic.chat_id}]),{timeout:10000})
  await until('topic navigation closes the panel',()=>document.querySelector('[data-testid="phone-room-controls-sheet"]')===null)
  await page.getByTestId('phone-room-topics').click()
  await page.getByRole('menuitem',{name:'回到群',exact:true}).click()
  await vi.waitFor(()=>expect(opened).toEqual([{kind:'chat',chatId:topic.chat_id},{kind:'chat',chatId:'room'}]),{timeout:10000})
 } finally { window.removeEventListener(OPEN_LINK_TARGET,capture) }
})

it.each([360,390].flatMap(width=>(['light','dark'] as const).map(theme=>({width,theme}))))('$width/$theme: the three-control row fits with one visible glyph per label and a clickable agent control between Topics and Work',async({width,theme})=>{
 await mount('room-task','chat:room',true,width,theme)
 await vi.waitFor(()=>{
  const controls=harness!.container.querySelectorAll<HTMLElement>('[data-phone-composer-controls] .gg-phone-composer-control')
  expect(controls).toHaveLength(3)
  for(const button of controls){
   expect(button.matches(':disabled, [data-disabled]')).toBe(false)
   expect(button.getBoundingClientRect().width,button.outerHTML).toBeGreaterThan(0)
   expect(button.getBoundingClientRect().height,button.outerHTML).toBeGreaterThan(0)
  }
 },{timeout:10000})
 await document.fonts.ready
 const row=harness!.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!
 const buttons=[...row.querySelectorAll<HTMLElement>('.gg-phone-composer-control')]
 expect(buttons.map(button=>button.getAttribute('aria-label'))).toEqual([expect.stringContaining('话题'),'智能体','工作'])
 expect(harness!.container.querySelector('[data-phone-inline-tools] [aria-label="添加"]')).not.toBeNull()
 const items=row.querySelector<HTMLElement>('.gg-phone-composer-controls-items')!
 expect(items.scrollWidth).toBeLessThanOrEqual(items.clientWidth)
 expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth)
 expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
 for(const [index,button] of buttons.entries()){
  const icons = [...button.querySelectorAll('svg')].filter(icon => icon.checkVisibility({ opacityProperty: true }))
  expect(icons).toHaveLength(1)
  const bounds = button.getBoundingClientRect()
  expect(button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2))).toBe(true)
  const box=button.getBoundingClientRect(),style=getComputedStyle(button)
  expect(box.y).toBe(buttons[0]!.getBoundingClientRect().y)
  expect(box.right).toBeLessThanOrEqual(width-16)
  expect([style.paddingLeft,style.paddingRight]).toEqual(['0px','0px'])
  const gap = (items.getBoundingClientRect().width - buttons.length * 44) / (buttons.length + 1)
  expect(box.left - items.getBoundingClientRect().left).toBeCloseTo(gap * (index + 1) + index * 44, 1)
  expect([box.width,box.height]).toEqual([44,32])
  const icon=icons[0]!.getBoundingClientRect()
  expect(icon.left + icon.width / 2).toBeCloseTo(box.left + box.width / 2, 1)
 }
 await page.elementLocator(buttons[1]!).click()
 await expect.element(page.getByTestId('phone-sidebar-agent')).toBeVisible()
 expect(buttons[1]!.getAttribute('aria-expanded')).toBe('true')
})
it('an unrelated task does not inherit room navigation',async()=>{
 await mount('other','chat:room');expect(document.querySelector('[data-testid="phone-room-topics"]')).toBeNull();expect(document.querySelector('[data-testid="phone-room-agents"]')).toBeNull()
})


it.each(['room-task', 'other'])('%s: Work keeps the engine fixed while model selection uses the existing action', async sessionId => {
 await mount(sessionId,sessionId === 'room-task' ? 'chat:room' : null,true)
 await page.getByTestId('agent-watch-create-model-device').click()
 const panel = document.querySelector('[data-testid="agent-watch-create-controls-sheet"]')!
 expect(panel.querySelectorAll('[data-testid="agent-watch-create-readonly"]')).toHaveLength(sessionId === 'room-task' ? 2 : 1)
 if (sessionId === 'other') expect(panel.querySelector('[data-dimension="machine"]')).toBeNull()
 expect(panel.querySelector('[data-dimension="machine"] button')).toBeNull()
 expect(harness!.container.querySelector('[data-composer-locked-agent]')).toBeNull()
 expect(harness!.container.querySelector('[data-testid="composer-model-trigger"]')).toBeNull()
 await page.getByTestId('agent-watch-create-options-drill').click()
 await page.getByRole('radio', {name:'咕咕 GPT-6 Luna',exact:true}).click()
 expect(actions.pickModel).toHaveBeenCalledWith('luna')
})

it.each([
 { frame: 'F51', offline: true }, { frame: 'F53', offline: false },
])('C $frame: production components in the measured phone viewport', async ({ frame, offline }) => {
 actions.offline = offline
 await mount('room-task', 'chat:room', true, 348, 'light', [], false, 694)
 expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
 await expect.element(page.getByTestId('phone-session-sidebar-controls')).toBeVisible()
 const capture = import.meta.env.VITE_PHONE_CHAT_ACTIONS_CAPTURE
 if (offline) {
  await expect.element(page.getByTestId('agent-watch-connection-status')).toHaveAttribute('data-state', 'device_offline')
  await expect.element(page.getByTestId('device-offline-help')).toBeVisible()
  expect(harness!.container.querySelector('[data-slot="composer-bar"]')).not.toBeNull()
 } else {
  await page.getByTestId('agent-watch-create-model-device').click()
  const sheet = page.getByTestId('agent-watch-create-controls-sheet')
  await expect.element(sheet).toBeVisible()
  await waitForEntranceSettled(sheet.element())
  const bodyRow = sheet.element().querySelector<HTMLElement>('[data-testid="agent-watch-create-readonly"]')!
  expect(bodyRow, 'Work has a real summary row in the phone shell').not.toBeNull()
  const { fontSize, lineHeight } = getComputedStyle(bodyRow)
  expect([fontSize, lineHeight]).toEqual(['15px', '20px'])
 }
 if (capture) await page.screenshot({ path: `__screenshots__/phone-chat-actions/${capture}/C-${frame}-348x694.png` })
})

it.each(['room-task', 'solo'])('%s: the shared row stays visible below the draft during editing', async sessionId => {
 await mount(sessionId,sessionId === 'room-task' ? 'chat:room' : null,true)
 const row = harness!.container.querySelector<HTMLElement>('[data-phone-composer-controls]')!
 const input = harness!.container.querySelector<HTMLElement>('[data-slot="composer-input"]')!
 const editor = input.querySelector<HTMLElement>('[contenteditable]')!
 const top = input.getBoundingClientRect().top
 expect(row.getBoundingClientRect().top).toBeGreaterThanOrEqual(input.getBoundingClientRect().bottom)
 editor.focus()
 expect(row.hidden).toBe(false)
 expect(row.getBoundingClientRect().height).toBe(32)
 expect(input.getBoundingClientRect().top).toBe(top)
 editor.blur()
 await until('existing controls return',()=>!row.hasAttribute('hidden'))
 expect(input.getBoundingClientRect().top).toBe(top)
})

const editable = () => harness!.container.querySelector<HTMLElement>('[contenteditable]')!
const sendMessage = () => page.getByRole('button', { name: '发送消息', exact: true }).click()
const menu = () => document.querySelector<HTMLElement>('[role="listbox"][data-slot="composer-menu"]')

it('reads on first open; native skill, provider command and saved prompt share the menu; tap fills only', async () => {
 actions.advertised = [
   { name: '$ts-check', token: '$ts-check', description: 'Static checks' },
   { name: 'review', token: '/review', description: 'Review changes', inputHint: 'optional context' },
 ]
 actions.prompts = [{ id: 'daily', title: '每日说明', prompt: '整理今日变更' }]
 await mount('room-task', 'chat:room', true, 360, 'dark', [], true)
 expect(actions.commandRead).not.toHaveBeenCalled()
 await page.elementLocator(editable()).click()
 await userEvent.keyboard('/')
 await expect.element(page.getByRole('option', { name: /review optional context/ })).toBeVisible()
 for (const name of ['命令', '技能', '提示词']) expect(menu()?.textContent).toContain(name)
 expect(editable().getAttribute('aria-activedescendant')).toBeNull()
 expect(actions.commandRead).toHaveBeenCalledExactlyOnceWith({ includeAdvertisedCommands: true })
 expect(actions.scanSkills).not.toHaveBeenCalled()
 await page.getByRole('option', { name: /\$ts-check/ }).click()
 expect(editable().textContent?.trim()).toBe('$ts-check')
 expect(actions.send).not.toHaveBeenCalled()
 await sendMessage()
 await until('the explicit send succeeds', () => actions.send.mock.calls.length === 1)
 expect(actions.send.mock.calls[0]![0].trim()).toBe('$ts-check')
})

it.each([['model', /GLM-5.3/, 'room-task'], ['effort', /高/, 'room-task'], ['model', /GLM-5.3/, 'solo'], ['effort', /高/, 'solo']] as const)('/%s opens its Work choices, tapped or sent; with words after it, it goes to the agent', async (name, choice, sessionId) => {
 actions.efforts = { low: { name: '低' }, high: { name: '高' } }
 actions.advertised = ['model', 'effort', 'mcp', 'review'].map(one => ({ name: one, token: `/${one}`, description: 'agent: ' + one }))
 await mount(sessionId, sessionId === 'room-task' ? 'chat:room' : null, true, 390, 'dark', [], true)
 if (sessionId === 'solo') expect(document.querySelector('[data-session-work]')).toBeNull()
 const sheet = page.getByTestId('agent-watch-create-controls-sheet')
 await page.elementLocator(editable()).click()
 await userEvent.keyboard('/')
 await expect.element(page.getByRole('option', { name: /review/ })).toBeVisible()
 expect([...menu()!.querySelectorAll('[role="option"]')].map(one => one.textContent)).toEqual(['/model模型', '/effort思考', expect.stringContaining('review')])
 await page.getByRole('option', { name: `/${name}` }).click()
 await expect.element(sheet.getByRole('radio', { name: choice })).toBeVisible()
 await sheet.getByRole('button', { name: '关闭', exact: true }).click()
 await until('the choices are closed', () => sheet.query() === null)
 expect(editable().textContent).toBe('')
 await page.elementLocator(editable()).click()
 await userEvent.keyboard(`/${name}`)
 await sendMessage()
 await expect.element(sheet.getByRole('radio', { name: choice })).toBeVisible()
 await until('the typed command is cleared', () => editable().textContent === '')
 expect(actions.send).not.toHaveBeenCalled()
 await sheet.getByRole('button', { name: '关闭', exact: true }).click()
 await until('the choices are closed again', () => sheet.query() === null)
 await page.elementLocator(editable()).click()
 await userEvent.keyboard(`/${name} high`)
 await sendMessage()
 await until('the words go to the agent', () => actions.send.mock.calls.length === 1)
 expect(actions.send.mock.calls[0]![0].trim()).toBe(`/${name} high`)
})

it('the slash menu still inserts a legacy host skill as an ordinary file reference', async () => {
 await mount('room-task', 'chat:room', true, 390, 'dark', [], true)
 await page.elementLocator(editable()).click()
 await userEvent.keyboard('/')
 await page.getByRole('option', { name: /代码检查/ }).click()
 await until('skill is an ordinary file reference', () => editable().querySelector('[data-mention-kind="file"]')?.textContent?.includes('代码检查') === true)
 expect(actions.scanSkills).toHaveBeenCalledOnce()
 expect(editable().querySelector('[data-skill-reference]')).toBeNull()
 expect(document.querySelector('[data-testid="agent-watch-create-controls-sheet"]')).toBeNull()
 expect(actions.send).not.toHaveBeenCalled()
 await sendMessage()
 await until('actual message sent', () => actions.send.mock.calls.length === 1)
 expect(actions.send.mock.calls[0]![0].trim()).toBe('@[代码检查](/native/review/SKILL.md)')
})

it('an old draft keeps its original file reference and sends it unchanged', async () => {
 const text = '@[代码检查](/native/review/SKILL.md) 检查这一段'
 actions.sourceDraft = { text }
 await mount('room-task', 'chat:room', true, 390, 'dark', [], true)
 await until('old draft restores as a file reference', () => editable().querySelector('[data-mention-kind="file"]') !== null)
 expect(editable().querySelector('[data-skill-reference]')).toBeNull()
 await sendMessage()
 await until('actual message sent', () => actions.send.mock.calls.length === 1)
 expect(actions.send.mock.calls[0]![0]).toBe(text)
})

it.each(['empty', 'legacy', 'offline'] as const)('%s host only shows no-match with a real, explicit advertisement', async (state) => {
 actions.advertised = state === 'empty' ? [] : undefined
 actions.offline = state === 'offline'
 if (actions.offline) actions.prompts = [{ id: 'daily', title: '每日说明', prompt: '整理今日变更' }]
 await mount('room-task', 'chat:room', true, 390, 'dark', [], true)
 await page.elementLocator(editable()).click()
 await userEvent.keyboard('/not-a-command')
 if (state === 'empty') {
   await expect.element(page.getByText('没有匹配的命令', { exact: true })).toBeVisible()
   expect(actions.scanSkills).not.toHaveBeenCalled()
 } else if (state === 'legacy') {
   await until('legacy host reads its fallback', () => actions.scanSkills.mock.calls.length === 1)
   await until('the menu is closed', () => menu() === null)
 } else {
   await until('the menu is closed', () => menu() === null)
   await userEvent.keyboard('{Backspace}'.repeat('not-a-command'.length))
   await expect.element(page.getByRole('option', { name: /每日说明/ })).toBeVisible()
   expect(actions.commandRead).not.toHaveBeenCalled()
   expect(actions.scanSkills).not.toHaveBeenCalled()
 }
 expect(actions.send).not.toHaveBeenCalled()
})

it.each([null, '话题读取失败'])('an unread topic list stays explicit and retryable: %s', async error=>{
 actions.topicError=error
 await mount('room-task','chat:room',true)
 await page.getByTestId('phone-room-topics').click()
 const panel=document.querySelector('[data-testid="phone-room-controls-sheet"]')!
 expect(panel.textContent).toContain(error ?? '正在读取话题')
 if(error){await page.getByRole('button',{name:'重试',exact:true}).click();expect(actions.reloadTopics).toHaveBeenCalledOnce()}
})

it('a childless Agent keeps Work alongside the inline draft without room navigation', async()=>{
 await mount('other',null,true)
 expect(document.querySelector('[data-session-work]')).not.toBeNull()
 expect(document.querySelector('[data-phone-inline-tools]')).not.toBeNull()
 expect(document.querySelector('[data-phone-composer-controls]')?.hasAttribute('hidden')).toBe(false)
 expect(document.querySelector('[data-testid="agent-watch-create-skills"]')).toBeNull()
 expect(document.querySelector('[data-testid="phone-room-topics"]')).toBeNull()
 expect(document.querySelector('[data-testid="phone-room-agents"]')).toBeNull()
})

it('the session page agent menu has 置顶 and no 提及, and 置顶 writes the same conversation pin as the group drawer', async () => {
 await mount('solo', null)
 await page.getByTestId('phone-room-agents').click()
 await expectRoomDrawer('phone-room-agents')
 expect(document.querySelector('.gg-phone-room-menu-count')?.textContent).toBe('1')
 const childChat = chat({ id: 'child-chat', kind: 'dm', peer_user_id: 'child-agent', name: '排版子智能体' })
 harness!.cleanup(); dispose?.()
 await mount('solo', null, false, 390, 'dark', [childChat])
 await page.getByTestId('phone-room-agents').click()
 await expectRoomDrawer('phone-room-agents')
 document.querySelector<HTMLElement>('[data-testid="phone-sidebar-agent"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 500 }))
 await until('the row menu opens', () => !!document.querySelector('[data-testid="phone-agent-pin"]'))
 expect(document.querySelector('[data-testid="phone-agent-mention"]')).toBeNull()
 await page.getByTestId('phone-agent-pin').click()
 expect(actions.pinChat).toHaveBeenCalledExactlyOnceWith('child-chat', true)
})

it('the session page agent menu offers 归档 on my own agent', async () => {
  await mount('solo', null, false, 390, 'dark', [], false, 844,
    { 'child-agent': displayIdentity('child-agent', { type: 'agent', display_name: '排版子智能体', owner_user_id: 'owner' }) })
  await page.getByTestId('phone-room-agents').click()
  await expectRoomDrawer('phone-room-agents')
  document.querySelector<HTMLElement>('[data-testid="phone-sidebar-agent"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 500 }))
  await until('the row menu opens', () => !!document.querySelector('[data-testid="phone-agent-archive"]'))
  expect(document.querySelector('[data-testid="phone-agent-mention"]')).toBeNull()
})
