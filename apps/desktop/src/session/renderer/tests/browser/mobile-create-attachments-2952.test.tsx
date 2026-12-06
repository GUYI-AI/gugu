import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { MessageProvider } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { ThemeProvider } from '@/store/theme'
import { NoticeHost } from '@/components/NoticeHost'
import { dismissNotice } from '@/lib/notices'
import { platform } from '@/platform'
import type { VoiceSocket } from '@/lib/voice/realtime-transcription'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { followRendererSession } from '@/lib/replica'
import { registerImageViewerHost, type ImageViewerItem } from '@/lib/imageViewer'
import { CreateSessionPage, CreateSessionSheet } from '@/mobile/agent-watch/CreateSessionPage'
import { composerDrafts } from '@renderer/features/sessions/composer-drafts'
import { mobileCreationDraftKey } from '@/mobile/agent-watch/create-session-draft'
import type { SessionpageSessionCreateRequest } from '@gugu/session-core/session-record/contract'
import { subscriptionModelOptionId } from '@gugu/session-core/models/custom-model'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerMainCatalog'
import '@/components/session-watch/agent-watch.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'
import '@/mobile/chat/phone-new-session.css'

// Real page, Thread and input. Only account/device, the host, the folder placement and the input outbox are isolated.
// These captures establish renderer behavior, not native picker, cloud upload or a real host admission.
const fixture = vi.hoisted(() => ({
  owner: 'attachment-page-owner',
  device: { device_id: 'attachment-device', label: 'Test device', hostname: 'fixture', platform: 'linux', status: 'online', is_online: true, last_seen_at: '2026-11-17T00:00:00Z', capabilities: { terminals: [], runtimes: ['codex'] } },
  create: vi.fn(), created: vi.fn(), close: vi.fn(), skills: vi.fn(), models: vi.fn(), chat: vi.fn(), place: vi.fn(), enqueue: vi.fn(), capture: vi.fn(),
}))
// A first turn with files on a host whose configuration is already ready: create, place into its DM, then send.

vi.mock('@/store/auth', async original => ({ ...(await original<typeof import('@/store/auth')>()), useAuth: () => ({ user: { id: fixture.owner } }) }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [fixture.device], phones: [] }) }))
vi.mock('@/components/session-watch/useMachineLabel', () => ({ useMachineLabel: () => ({ label: () => 'Test device', isHome: () => false }) }))
vi.mock('@/hooks/useWakeCloudComputer', () => ({ useCloudComputerWake: () => ({ issue: null, dropped: false, retry: vi.fn() }) }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class extends Error { code = 'fixture' },
  machineRpc: (deviceId: string) => ({ sessionTimeline: { sessionCreateSkills: (input: unknown) => fixture.skills(deviceId, input) } }),
  fetchCreateOptions: async () => ({ projects: [], lastUsed: null, harnesses: [{ id: 'codex', name: 'Codex', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: [] }] }),
  fetchCreateModels: (...args: unknown[]) => fixture.models(...args),
  createSession: fixture.create, ensureAgentChatOn: fixture.chat,
  fetchPhoneCreateOptions: vi.fn(), fetchPhoneCreateModels: vi.fn(), createPhoneSession: fixture.create,
}))
// A group task starts only in one of the group's folders: the group has one on the fixture device.
vi.mock('@/lib/groups/groupMounts', async original => ({ ...await original<object>(),
  // Outside a group too: the computer has a folder, so a new Agent starts there (owner 12-04, no 「不用文件夹」).
  myMounts: (await import('@/lib/replica')).replica({ name: 'myMounts', scope: 'account', fresh: Infinity,
    read: async () => [{ chatId: 'any-chat', deviceId: 'attachment-device', path: '/fixture', createdAt: '2026-12-04T00:00:00.000Z' }] }),
  useGroupMounts: (chatId: string | null) => chatId
    ? { state: 'value', value: [{ chatId, deviceId: 'attachment-device', path: '/fixture', createdAt: '2026-12-04T00:00:00.000Z' }], stale: false, error: null }
    : { state: 'unknown' },
}))
vi.mock('@/lib/attachmentsEndpoint', () => ({ placeFolderFile: (file: File, to: unknown) => fixture.place(file, to) }))
vi.mock('@/lib/outbox/kinds/sessionInput', async original => ({ ...(await original<object>()), enqueueSessionInput: fixture.enqueue }))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: fixture.capture }))
vi.mock('@/lib/voice/voice-access', async original => ({
  ...(await original<typeof import('@/lib/voice/voice-access')>()),
  createGatewayVoiceAccess: () => ({
    connect: async () => ({ socket: new CreationVoiceSocket(), model: 'gpt-live-transcribe', release: vi.fn() }),
    dispose: vi.fn(),
  }),
}))
vi.mock('@/lib/voice/voice-journal', () => ({ openVoiceJournal: async () => ({ save: async () => {}, remove: async () => {}, clear: async () => {} }) }))

const voicePrompt = '请整理今天的会议纪要'
const group = { chatId: 'fixture-group', name: '项目群' }
class CreationVoiceSocket implements VoiceSocket {
  readyState = 1
  onopen: VoiceSocket['onopen'] = null
  onmessage: VoiceSocket['onmessage'] = null
  onclose: VoiceSocket['onclose'] = null

  send(raw: string) {
    const { type } = JSON.parse(raw)
    if (type === 'session.update') queueMicrotask(() => this.event('session.updated'))
    if (type === 'input_audio_buffer.commit') queueMicrotask(() => {
      this.event('input_audio_buffer.committed', { item_id: 'tail' })
      this.event('conversation.item.input_audio_transcription.completed', { item_id: 'tail', content_index: 0, transcript: voicePrompt })
    })
  }
  close() { this.readyState = 3 }
  event(type: string, fields = {}) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify({ type, ...fields }) }))
  }
}

let root: Root | null = null, host: HTMLDivElement | null = null, sequence = 0
const created = { conversationId: 'created-task', projectId: 'actual-project', title: 'Attachment task' }
const folderFile = (file: File) => ({ itemId: file.name, name: file.name })
/** The turn's words with its files linked after them (`fileLinkLines`): here no words, only the links. */
const links = (...files: File[]) => files.map(file => `[${file.name}](gugu-file://${file.name})`).join('\n')
// #4561: Codex offers its directory only through the subscription in effect (rows carry its plan), never as bare native rows.
const nativeModel = subscriptionModelOptionId('personal', 'native-model')
const newModel = subscriptionModelOptionId('personal', 'new-model')
const originalModels = {
  harness: 'codex', transport: 'acp', selected: nativeModel, selectedEffort: null, efforts: [],
  harnessState: 'ready', harnessAuth: 'signed-in', selectedCredential: 'credentialed', models: [{ id: nativeModel, name: 'Native model', description: 'ChatGPT Plus', source: 'harness' }],
}
beforeEach(() => {
  fixture.owner = `attachment-page-owner-${++sequence}`
  for (const mock of [fixture.created, fixture.create, fixture.close, fixture.skills, fixture.chat, fixture.place, fixture.enqueue, fixture.capture]) mock.mockReset()
  fixture.models.mockReset().mockResolvedValue(originalModels)
  fixture.skills.mockResolvedValue({ ok: false, error: { code: 'unknown_method', message: "No handler registered for 'sessionTimeline.sessionCreateSkills'" } })
  fixture.create.mockResolvedValue(created)
  fixture.chat.mockResolvedValue('actual-dm')
  fixture.place.mockImplementation(async (file: File) => folderFile(file))
  fixture.enqueue.mockImplementation(async (input: object) => ({ ...input, id: 'first-input' }))
})
afterEach(() => {
  root?.unmount(); host?.remove(); root = null; host = null
  composerDrafts.discard(mobileCreationDraftKey(fixture.owner))
  composerDrafts.discard(mobileCreationDraftKey(fixture.owner, group.chatId))
  dismissNotice('voice-input')
  document.documentElement.removeAttribute('data-theme')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function render(theme: 'light' | 'dark', inGroup = false) {
  root!.render(<ThemeProvider><LocalizationProvider><SessionUiTheme theme={theme}><MessageProvider locale="zh-CN" translate={translateSessionMessage}>
    {inGroup
      ? <CreateSessionSheet group={group} onClose={fixture.close} onCreated={fixture.created} />
      : <CreateSessionPage onCreated={fixture.created} />}
    {createPortal(<NoticeHost />, document.body)}
    <span hidden data-creation-fixture-owner={fixture.owner} />
  </MessageProvider></SessionUiTheme></LocalizationProvider></ThemeProvider>)
}
async function mount(theme: 'light' | 'dark', inGroup = false) {
  await page.viewport(390, 844); setLocalePreference('zh-CN'); writeThemePreference(theme)
  followRendererSession('SIGNED_IN', fixture.owner)
  host = document.body.appendChild(document.createElement('div')); host.dataset.phoneShell = ''; host.dataset.taScope = ''
  // Match MainLayout's phone shell boundary; the production CreateSessionPage/Thread stay real.
  host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--ta-panel-bg)'
  root = createRoot(host); render(theme, inGroup)
  const surface = () => document.querySelector<HTMLElement>(
    inGroup ? '[data-testid="phone-group-agent-sheet"]' : '[data-testid="agent-watch-create-page"]',
  )
  await until('real empty creation input and attachment control', () => !!surface()?.querySelector('[contenteditable]') && !!surface()?.querySelector('[data-phone-attachment]'))
  const mounted = surface()!
  expect(mounted.textContent).toContain(inGroup ? '创建智能体' : '新建智能体')
  expect(mounted.querySelector('[contenteditable]')?.getAttribute('aria-label')).toBe('输入任务内容')
  expect(mounted.textContent).not.toContain('agentWatch.')
  return mounted
}
async function choose(file: File) {
  const picker = host!.querySelector<HTMLInputElement>('input[type="file"]')!
  const selection = new DataTransfer(); selection.items.add(file); picker.files = selection.files
  picker.dispatchEvent(new Event('change', { bubbles: true }))
  await until('original file is staged in the real composer', () => !!host?.querySelector('[data-slot="composer-attachment"]'))
}
async function send() {
  await until('real send control ready', () => host?.querySelector<HTMLButtonElement>('[data-phone-send]')?.disabled === false)
  await page.elementLocator(host!.querySelector<HTMLElement>('[data-phone-send]')!).click()
}

// Owner 12-05 (work msg:75416940): the phone's New agent page reads as the desktop one — the same title, the same empty
// state (ink illustration, one hint, starters into the composer), and the machine control names the machine, not 「工作」.
it.each(['light', 'dark'] as const)('%s: the full page carries the desktop empty state and names the machine', async theme => {
  const surface = await mount(theme)
  expect(surface.querySelector('.gg-pane-title')?.textContent).toBe('新建智能体')
  const hero = surface.querySelector<HTMLElement>('[data-testid="agent-watch-create-hero"]')!
  expect(hero.querySelector('[data-illustration="new-task"]')).not.toBeNull()
  expect(hero.textContent).toContain('说说你想做的事，电脑和文件夹在下面选。')
  // A folder is chosen (the fixture computer has one): the desktop page's folder starters, by the same rule.
  expect([...hero.querySelectorAll('[data-testid="agent-watch-create-starter"]')].map(one => one.textContent)).toEqual(['讲讲这个文件夹', '修一个挂掉的测试', '总结一个文件'])
  expect(hero.querySelector('h1')).toBeNull()
  const machine = surface.querySelector<HTMLElement>('[data-testid="agent-watch-create-model-device"]')!
  expect(machine.textContent).toBe('Test device')
  await page.elementLocator(machine).click()
  await expect.element(page.getByRole('heading', { name: '在哪台电脑上干活', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  const starter = hero.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-starter"]')!
  await page.elementLocator(starter).click()
  await until('starter text in the real composer', () => surface.querySelector('[contenteditable]')?.textContent === starter.textContent)
})

const voiceSurfaces = [
  { name: 'full page', theme: 'light', inGroup: false },
  { name: 'group sheet', theme: 'dark', inGroup: true },
] as const

it.each(voiceSurfaces)('voice entry on the $name sends the finalized recording as the first prompt', async ({ theme, inGroup }) => {
  const stop = vi.fn()
  fixture.capture.mockResolvedValue({ stop })
  const surface = await mount(theme, inGroup)
  const microphone = surface.querySelector<HTMLButtonElement>('[data-voice-microphone]')
  const sendButton = surface.querySelector<HTMLButtonElement>('[data-phone-send]')!
  expect(microphone).not.toBeNull()
  expect(microphone!.querySelector('svg')!.getBoundingClientRect().right).toBeLessThanOrEqual(sendButton.querySelector('svg')!.getBoundingClientRect().left)
  await page.elementLocator(microphone!).click()
  await until('the microphone is capturing inside the creation composer', () => fixture.capture.mock.calls.length === 1)
  // 0.3 s at speech level: quiet alone is never transcribed (`realtime-transcription`).
  fixture.capture.mock.calls[0]![1](new Uint8Array(14400).fill(0x22), .5)
  const recording = page.elementLocator(surface.querySelector('[data-slot="composer-voice-row"]')!)
  await recording.getByRole('button', { name: '发送消息' }).click()
  await until('the first prompt was submitted and accepted', () => fixture.created.mock.calls.length === 1)
  expect(stop).toHaveBeenCalled()
  expect(fixture.create).toHaveBeenCalledExactlyOnceWith(fixture.device.device_id, expect.objectContaining({ prompt: voicePrompt }))
  expect(fixture.created.mock.calls[0]?.[2]).toMatchObject({ text: voicePrompt })
  const request: SessionpageSessionCreateRequest = fixture.create.mock.calls[0]![1]
  expect(request.chatId).toBe(inGroup ? group.chatId : undefined)
  expect(request.taskChatId).toBe(inGroup ? group.chatId : undefined)
})

it.each(voiceSurfaces)('voice entry on the $name reports microphone denial in the top notice card', async ({ theme, inGroup }) => {
  fixture.capture.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'))
  const settings = vi.spyOn(platform, 'openSystemPermissionSettings').mockResolvedValue(false)
  const surface = await mount(theme, inGroup)
  const microphone = surface.querySelector<HTMLButtonElement>('[data-voice-microphone]')
  expect(microphone).not.toBeNull()
  await page.elementLocator(microphone!).click()
  const notice = page.getByTestId('notice-deck').getByRole('alert')
  await expect.element(notice).toHaveTextContent('麦克风没有开')
  await until('the returned microphone reflects the denial', () => !!surface.querySelector('[data-voice-microphone][data-denied]'))
  expect(surface.querySelector('[role="alert"]')).toBeNull()
  expect(fixture.create).not.toHaveBeenCalled()
  const openSettings = notice.getByRole('button', { name: '打开系统设置' })
  const button = await openSettings.element()
  const { x, y, width, height } = button.getBoundingClientRect()
  expect(button.contains(document.elementFromPoint(x + width / 2, y + height / 2))).toBe(true)
  await openSettings.click()
  expect(settings).toHaveBeenCalledExactlyOnceWith('microphone')
  expect(fixture.close).not.toHaveBeenCalled()
})

it('opening the new task model list refreshes the directory without re-probing the selected model', async () => {
  await mount('light')
  await page.getByTestId('agent-watch-create-model-device').click()
  const modelButton = () => document.querySelector<HTMLElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="model"]')!
  await page.elementLocator(modelButton()).click()
  const modelRow = `[data-dimension="model"][data-option-id="${nativeModel}"]`
  await until('the current native model is offered', () => !!document.querySelector(modelRow))
  await page.elementLocator(document.querySelector<HTMLElement>(modelRow)!).click()
  await until('the explicitly selected model and its options have been read', () => fixture.models.mock.calls.some(([, , , model]) => model === nativeModel))
  fixture.models.mockClear().mockResolvedValue({
    ...originalModels, models: [...originalModels.models, { id: newModel, name: 'New Model', description: 'ChatGPT Plus', source: 'harness' }],
  })
  await page.elementLocator(modelButton()).click()
  await until('the new host model appears', () => !!document.querySelector(`[data-option-id="${newModel}"]`))
  expect(fixture.models.mock.calls).toEqual([[fixture.device.device_id, 'codex', null, null]])
  expect(document.querySelector(`[data-option-id="${nativeModel}"]`)?.getAttribute('aria-checked')).toBe('true')
})
it.each(['light', 'dark'] as const)('%s: New task opens its picker without a draft, retains a File and removes it without creating', async theme => {
  await mount(theme)
  const attach = host!.querySelector<HTMLElement>('[data-phone-attachment]')!
  expect(attach.closest('[data-slot="composer"]')).not.toBeNull()
  expect(host!.querySelector('[data-testid="phone-attachment-menu"]')).toBeNull()
  expect(host!.querySelector('[contenteditable]')?.textContent).toBe('')
  const picker = host!.querySelector<HTMLInputElement>('input[type="file"]')!, click = vi.spyOn(picker, 'click').mockImplementation(() => {})
  await page.elementLocator(attach).click(); expect(click).toHaveBeenCalledTimes(1)
  await page.screenshot({ path: `__screenshots__/owner-phone-regression/A-${theme}-create-empty.png` })
  const file = new File(['original bytes'], 'original.txt', { type: 'text/plain' })
  await choose(file)
  expect(composerDrafts.forKey(mobileCreationDraftKey(fixture.owner)).pending[0]!.file).toBe(file)
  await page.screenshot({ path: `__screenshots__/owner-phone-regression/A-${theme}-create-file-draft.png` })
  await page.elementLocator(host!.querySelector<HTMLElement>('[data-slot="composer-attachment"] button[aria-label]')!).click()
  await until('file removed', () => !host?.querySelector('[data-slot="composer-attachment"]'))
  expect(fixture.create).not.toHaveBeenCalled()
})
it('replaces only the chosen draft image and places the edited File on first send', async () => {
  await mount('light')
  const first = new File(['first'], 'first.png', { type: 'image/png' })
  const second = new File(['second'], 'second.png', { type: 'image/png' })
  const edited = new File(['edited first'], 'first-annotated.png', { type: 'image/png' })
  const draft = composerDrafts.forKey(mobileCreationDraftKey(fixture.owner))
  const chips = () => host!.querySelectorAll<HTMLElement>('[data-slot="composer-attachment"]')
  await choose(first)
  await choose(second)
  await until('both images staged and rendered', () => draft.pending.length === 2 && chips().length === 2)
  const ids = draft.pending.map(({ chip }) => chip.id)
  const open = vi.fn<(item: ImageViewerItem) => void>()
  const unregister = registerImageViewerHost(({ items, index }) => open(items[index]!))
  try {
    await page.elementLocator(chips()[1]!).click()
    expect(open.mock.lastCall?.[0].alt).toBe(second.name)
    expect(draft.pending.map(({ file }) => file)).toEqual([first, second])

    await page.elementLocator(chips()[0]!).click()
    const image = open.mock.lastCall?.[0]
    expect(image?.alt).toBe(first.name)
    expect(image?.replace).toBeDefined()
    await image!.replace!(edited, '')
    expect(draft.pending.map(({ chip }) => chip.id)).toEqual(ids)
    expect(draft.pending.map(({ file }) => file)).toEqual([edited, second])
    await send()
    await until('first turn sent', () => fixture.created.mock.calls.length === 1)
    expect(fixture.place.mock.calls).toEqual([[edited, { chatId: 'actual-dm', owner: fixture.owner }], [second, { chatId: 'actual-dm', owner: fixture.owner }]])
    expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(edited, second) })
  } finally {
    unregister()
  }
})
it('a first turn with files: the session is made with none, its files go into its DM, then the turn is sent; a failed file retries into the same session', async () => {
  await mount('dark')
  fixture.place.mockRejectedValueOnce(new Error('Upload disconnected'))
  const file = new File(['original bytes'], 'retry.txt', { type: 'text/plain' })
  await choose(file); await send()
  await until('failure and restored original file', () => !!host?.querySelector('[role="alert"]') && !!host?.querySelector('[data-slot="composer-attachment"]'))
  expect(fixture.create).toHaveBeenCalledTimes(1); expect(fixture.enqueue).not.toHaveBeenCalled()
  const request = fixture.create.mock.calls[0]![1] as SessionpageSessionCreateRequest
  expect(request).toMatchObject({ prompt: '', fileNames: ['retry.txt'] }); expect(request).not.toHaveProperty('files')
  expect(fixture.chat).toHaveBeenCalledWith(fixture.device.device_id, { projectId: created.projectId, sessionId: created.conversationId })
  expect(composerDrafts.forKey(mobileCreationDraftKey(fixture.owner)).pending[0]!.file).toBe(file)
  await page.screenshot({ path: '__screenshots__/owner-phone-regression/A-create-placement-failed.png' })
  await send()
  await until('the same session gets its first turn', () => fixture.created.mock.calls.length === 1)
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(file) })
  // onCreated(device, session, firstPrompt, result): the first turn is the one the outbox took.
  expect(fixture.created.mock.calls[0]![2]).toMatchObject({ id: 'first-input', text: '' })
})

it('in a group, files with no words: the agent is born in that group, so they go into its folder, ❌ the agent\'s DM', async () => {
  const sheet = await mount('dark', true)
  const file = new File(['group bytes'], 'brief.txt', { type: 'text/plain' })
  // The sheet is drawn over the page (a portal), not in the page's host.
  const picker = sheet.querySelector<HTMLInputElement>('input[type="file"]')!
  const selection = new DataTransfer(); selection.items.add(file); picker.files = selection.files
  picker.dispatchEvent(new Event('change', { bubbles: true }))
  await until('the sheet staged the file', () => !!sheet.querySelector('[data-slot="composer-attachment"]'))
  await until('the sheet can send', () => sheet.querySelector<HTMLButtonElement>('[data-phone-send]')?.disabled === false)
  await page.elementLocator(sheet.querySelector<HTMLElement>('[data-phone-send]')!).click()
  await until('the first turn was sent', () => fixture.created.mock.calls.length === 1)
  expect(fixture.place.mock.calls).toEqual([[file, { chatId: group.chatId, owner: fixture.owner }]])
  expect(fixture.chat).not.toHaveBeenCalled()
  expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(file) })
})

async function chooseBoth(first: File, second: File) {
  await choose(first); await choose(second)
  await until('both files staged', () => host!.querySelectorAll('[data-slot="composer-attachment"]').length === 2)
}
it('two files, the second did not go into the DM: the retry places only that one and sends both once', async () => {
  await mount('dark')
  const first = new File(['first bytes'], 'first.txt', { type: 'text/plain' })
  const second = new File(['second bytes'], 'second.txt', { type: 'text/plain' })
  let failSecond = true
  fixture.place.mockImplementation(async (file: File) => {
    if (file === second && failSecond) { failSecond = false; throw new Error('Upload disconnected') }
    return folderFile(file)
  })
  await chooseBoth(first, second); await send()
  await until('failure and both files restored', () => !!host?.querySelector('[role="alert"]')
    && host!.querySelectorAll('[data-slot="composer-attachment"]').length === 2)
  expect(fixture.place.mock.calls.map(([file]) => file)).toEqual([first, second])
  expect(fixture.enqueue).not.toHaveBeenCalled()
  await send()
  await until('the same session gets its first turn', () => fixture.created.mock.calls.length === 1)
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.place.mock.calls.map(([file]) => file)).toEqual([first, second, second])
  expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(first, second) })
})
it('two files that both went into the DM are not placed again when the turn is resent', async () => {
  await mount('dark')
  const first = new File(['first bytes'], 'first.txt', { type: 'text/plain' })
  const second = new File(['second bytes'], 'second.txt', { type: 'text/plain' })
  fixture.enqueue.mockRejectedValueOnce(new Error('Outbox unavailable'))
  await chooseBoth(first, second); await send()
  await until('failure and both files restored', () => !!host?.querySelector('[role="alert"]')
    && host!.querySelectorAll('[data-slot="composer-attachment"]').length === 2)
  await send()
  await until('the same session gets its first turn', () => fixture.created.mock.calls.length === 1)
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.place.mock.calls.map(([file]) => file)).toEqual([first, second])
  const turn = { deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(first, second) }
  expect(fixture.enqueue.mock.calls).toEqual([[turn], [turn]])
})

// Observe the real Page catch -> rendererLogger -> console sink for a phone/web target.
// No logging helper, Page, Thread, ModelChoices or creation coordinator is replaced.
function creationLogCapture() {
  vi.stubGlobal('electronAPI', undefined)
  const sink = vi.spyOn(console, 'warn').mockImplementation(() => {})
  return { sink, rows: () => sink.mock.calls.filter(args => args[0] === '[mobile/agent-watch] create session failed') }
}

it('logs only a fixed code from the actual Page catch and retries the original File into the same session', async () => {
  const logs = creationLogCapture()
  await mount('dark')
  const file = new File(['original private bytes'], 'page.owner@example.invalid.txt', { type: 'text/plain' })
  const failure = Object.assign(new Error('/private/edge-page-sentinel/receipt.json; page.owner@example.invalid'), { code: 'EACCES' })
  fixture.place.mockRejectedValueOnce(failure)
  await choose(file); await send()
  await until('real Page failure is logged and the File is restored', () => logs.rows().length === 1
    && !!host?.querySelector('[role="alert"]') && !!host?.querySelector('[data-slot="composer-attachment"]'))

  expect(logs.rows()).toEqual([['[mobile/agent-watch] create session failed', { code: 'EACCES' }]])
  expect(JSON.stringify(logs.sink.mock.calls)).not.toMatch(/edge-page-sentinel|page\.owner@example\.invalid|receipt\.json/)
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.enqueue).not.toHaveBeenCalled()
  expect(composerDrafts.forKey(mobileCreationDraftKey(fixture.owner)).pending[0]!.file).toBe(file)

  await send()
  await until('the same session gets its first turn after retry', () => fixture.created.mock.calls.length === 1)
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.place).toHaveBeenCalledTimes(2)
  for (const [placed] of fixture.place.mock.calls) expect(placed).toBe(file)
  expect(fixture.enqueue).toHaveBeenCalledOnce()
  expect(logs.rows()).toHaveLength(1)
})

it('keeps a late A failure out of logs and B draft, then retries only the original A session', async () => {
  const logs = creationLogCapture()
  await mount('dark')
  const ownerA = fixture.owner, ownerB = `${ownerA}-next`
  const fileA = new File(['account A original bytes'], 'late.owner@example.invalid.txt', { type: 'text/plain' })
  const fileB = new File(['account B draft bytes'], 'account-b-draft.txt', { type: 'text/plain' })
  const pending = Promise.withResolvers<never>()
  let placementStarted = false
  fixture.place.mockImplementationOnce(() => { placementStarted = true; return pending.promise })
  try {
    await choose(fileA); await send()
    await until('A placement is in flight', () => fixture.place.mock.calls.length === 1)

    fixture.owner = ownerB
    followRendererSession('SIGNED_IN', ownerB); render('dark')
    await until('B owns an empty editor', () => !!host?.querySelector(`[data-creation-fixture-owner="${ownerB}"]`)
      && !!host?.querySelector('[contenteditable]')
      && !host?.querySelector('[data-slot="composer-attachment"]'))
    await choose(fileB)
    pending.reject(Object.assign(new Error('/private/edge-late-sentinel/receipt.json; late.owner@example.invalid'), { code: 'EACCES' }))
    await until('A late failure reaches the actual Page log boundary', () => logs.rows().length === 1)

    expect(logs.rows()).toEqual([['[mobile/agent-watch] create session failed', { code: 'EACCES' }]])
    expect(JSON.stringify(logs.sink.mock.calls)).not.toMatch(/edge-late-sentinel|late\.owner@example\.invalid|receipt\.json/)
    expect(fixture.created).not.toHaveBeenCalled()
    expect(fixture.enqueue).not.toHaveBeenCalled()
    expect(host!.querySelector('[role="alert"]')).toBeNull()
    expect(composerDrafts.forKey(mobileCreationDraftKey(ownerB)).pending).toHaveLength(1)
    expect(composerDrafts.forKey(mobileCreationDraftKey(ownerB)).pending[0]!.file).toBe(fileB)

    fixture.owner = ownerA
    followRendererSession('SIGNED_IN', ownerA); render('dark')
    await until('the original A File is hydrated into its editor', () => !!host?.querySelector(`[data-creation-fixture-owner="${ownerA}"]`)
      && !!host?.querySelector('[data-slot="composer-attachment"]')
      && !!host?.textContent?.includes(fileA.name))
    expect(composerDrafts.forKey(mobileCreationDraftKey(ownerA)).pending[0]!.file).toBe(fileA)
    await send()
    await until('only original A session gets its first turn', () => fixture.created.mock.calls.length === 1)
    expect(fixture.create).toHaveBeenCalledTimes(1)
    expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: created.conversationId, text: links(fileA) }))
    expect(fixture.place).toHaveBeenCalledTimes(2)
    for (const [placed] of fixture.place.mock.calls) expect(placed).toBe(fileA)
    expect(composerDrafts.forKey(mobileCreationDraftKey(ownerB)).pending[0]!.file).toBe(fileB)
  } finally {
    if (placementStarted) pending.reject(new Error('fixture cleanup'))
    composerDrafts.discard(mobileCreationDraftKey(ownerA))
    composerDrafts.discard(mobileCreationDraftKey(ownerB))
  }
})

it('keeps a missing skill method distinct from empty skills and retries the same selected target', async () => {
  await mount('dark')
  await page.getByTestId('agent-watch-create-skills').click()
  await until('host compatibility error is visible', () => document.querySelector('[data-testid="agent-watch-create-skills-error"]')?.getAttribute('data-failure') === 'method-unavailable')
  expect(fixture.skills).toHaveBeenCalledExactlyOnceWith('attachment-device', { harness: 'codex' })
  await expect.element(page.getByRole('alert')).toHaveTextContent('Test device')
  await expect.element(page.getByRole('alert')).toHaveTextContent('检查该设备的咕咕版本后重试')
  expect(document.body.textContent).not.toContain('没有可用的技能')
  await page.screenshot({ path: '__screenshots__/owner-phone-regression/C-create-unsupported-host.png' })
  fixture.skills.mockResolvedValueOnce({ ok: true, value: { skills: [
    { id: '/native/code/SKILL.md', name: '代码检查', description: '检查所选项目' },
    { id: '/native/notes/SKILL.md', name: '会议记录', description: '整理会议记录' },
  ] } })
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await until('selected host catalog is available after retry', () => !!document.querySelector('[data-skill-id="/native/code/SKILL.md"]'))
  expect(fixture.skills.mock.calls[1]).toEqual(fixture.skills.mock.calls[0])
  await page.getByRole('searchbox', { name: '搜索技能' }).fill('检查')
  await expect.element(page.getByRole('checkbox', { name: /代码检查/ })).toBeVisible()
  expect(document.querySelector('[data-skill-id="/native/notes/SKILL.md"]')).toBeNull()
  await page.screenshot({ path: '__screenshots__/owner-phone-regression/C-create-retry-search-transport-fixture.png' })
})
