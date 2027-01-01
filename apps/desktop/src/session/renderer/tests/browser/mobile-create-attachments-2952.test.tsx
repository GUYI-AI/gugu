import { act } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { MessageProvider, PASTED_TEXT_AS_FILE_MIN_CHARS } from '@gugu/session-ui/react/components'
import { LocalizationProvider, setLocalePreference } from '@/i18n'
import { sessionFlowText } from '@/components/session-watch/session-flow-catalog'
import { SessionUiTheme } from '@/components/sessionpage/SessionUiTheme'
import { ThemeProvider } from '@/store/theme'
import { pressBack } from '@/components/ui/sheetStack'
import { NoticeHost } from '@/components/NoticeHost'
import { dismissNotice } from '@/lib/notices'
import { platform } from '@/platform'
import type { VoiceSocket } from '@/lib/voice/realtime-transcription'
import { writeThemePreference } from '@renderer/lib/theme/host-theme'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { followRendererSession } from '@/lib/replica'
import { registerImageViewerHost, type ImageViewerItem } from '@/lib/imageViewer'
import { CreateSessionPage, GroupCreationPage } from '@/mobile/agent-watch/CreateSessionPage'
import { composerDrafts } from '@renderer/features/sessions/composer-drafts'
import { mobileCreationDraftKey } from '@/mobile/agent-watch/create-session-draft'
import type { SessionpageSessionCreateRequest } from '@gugu/session-core/session-record/contract'
import { until, waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { pasteText, writeComposer } from '../../../../../../../tests/support/composerEditor'
import '@/i18n/registerMessagingCatalog'
import '@/i18n/registerAgentsCatalog'
import '@/i18n/registerMainCatalog'
import '@/components/session-watch/agent-watch.css'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

// Real page, Thread and input. Only account/device, the host, the folder placement and the input outbox are isolated.
// These captures establish renderer behavior, not native picker, cloud upload or a real host admission.
const fixture = vi.hoisted(() => ({
  owner: 'attachment-page-owner', empty: false, offline: false, onPhone: false, photos: false, photo: vi.fn(), mount: vi.fn(), registerProject: vi.fn(), inspectProject: vi.fn(),
  device: { device_id: 'attachment-device', label: 'Test device', hostname: 'fixture', platform: 'linux', status: 'online', is_online: true, last_seen_at: '2026-11-17T00:00:00Z', capabilities: { terminals: [], runtimes: ['codex'] } },
  phone: { device_id: 'phone-install-owner', label: 'Pixel', hostname: 'phone', platform: 'android', status: 'online', is_online: true, last_seen_at: '2026-11-17T00:00:00Z', capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } },
  create: vi.fn(), saveAvatar: vi.fn(async () => {}), created: vi.fn(), close: vi.fn(), skills: vi.fn(), models: vi.fn(), chat: vi.fn(), reread: vi.fn(async () => {}), place: vi.fn(), enqueue: vi.fn(), capture: vi.fn(),
}))
// A first turn with files on a host whose configuration is already ready: create, then send it, its files going into its DM.

vi.mock('@/lib/shellStores', async original => {
  const real = await original<typeof import('@/lib/shellStores')>()
  return { ...real, useShellStores: () => ({ ...real.useShellStores(), contacts: { get: () => ({ uploadAgentAvatar: fixture.saveAvatar }) } }) }
})
// The page reads the remembered folder from the account's own settings: none here. A read refused at the network is a
// failed read, which the page says and chooses nothing for.
vi.mock('@/lib/groups/inviteConfirm', async original => ({ ...await original<object>(), confirmNewAgent: async () => ({ confirmed: false }) }))
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(), readUserSettingsConfig: async () => ({}) }))
vi.mock('@/store/auth', async original => ({ ...(await original<typeof import('@/store/auth')>()), useAuth: () => ({ user: { id: fixture.owner } }) }))
vi.mock('@/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: fixture.onPhone ? [fixture.phone] : fixture.offline ? [] : [fixture.device], phones: [] }) }))
vi.mock('@/components/session-watch/useMachineLabel', () => ({ useMachineLabel: () => ({ label: () => 'Test device', isHome: () => false }) }))
vi.mock('@/hooks/useWakeCloudComputer', () => ({ useCloudComputerWake: () => ({ issue: null, dropped: false, retry: vi.fn() }) }))
vi.mock('@/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class extends Error { constructor(readonly code: string, message?: string) { super(message) } },
  machineRpc: (deviceId: string) => ({
    sessionTimeline: { sessionCreateSkills: (input: unknown) => fixture.skills(deviceId, input) },
    projects: {
      inspectProjectPath: fixture.inspectProject,
      createProject: fixture.registerProject,
      listProjectFolders: async (projectId: string) => ({ success: true, data: [
        { kind: 'root', path: projectId === 'registered-project' ? '/work/selected' : '/fixture' },
      ] }),
    },
  }),
  fetchCreateOptions: async (_deviceId: string, phoneHost?: boolean) => phoneHost
    ? { projects: [{ id: 'phone-project', name: 'Phone', path: '/p' }], lastUsed: null, harnesses: [{ id: 'pi', name: 'Pi', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: ['read-only'] }] }
    : { projects: [], lastUsed: null, harnesses: [{ id: 'codex', name: 'Codex', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: [] }] },
  fetchCreateModels: async (deviceId: string, harness: string, sessionView: unknown, model: unknown, phoneHost?: boolean) => phoneHost
    ? { harness: 'pi', models: [], efforts: [], selected: null, selectedEffort: null }
    : fixture.models(deviceId, harness, sessionView, model),
  createSession: fixture.create, ensureAgentChatOn: fixture.chat,
}))
// A task mount exists in each creation context used by the attachment tests.
vi.mock('@/lib/groups/groupMounts', async original => ({ ...await original<object>(),
  myMounts: { reread: fixture.reread },
  useAgentCreationMounts: (chatId: string | null) => ({ state: 'value', value: fixture.empty ? [] : [
    { chatId: chatId ?? 'task-dm', deviceId: 'attachment-device', path: '/fixture', createdAt: '2026-12-04T00:00:00.000Z' },
  ], stale: false, error: null }), mountFolder: fixture.mount,
}))
vi.mock('@/lib/deviceFs', async (original) => ({
  ...await original<object>(),
  deviceFsListDirectory: async () => ({ result: { path: '/work/selected', home: '/home/fixture', entries: [] } }),
}))
vi.mock('@/lib/attachmentsEndpoint', () => ({ placeFolderFile: (file: File, to: unknown) => fixture.place(file, to) }))
// A first turn's files go with it (`holdTurnFile`), into the folder `place` names: the outbox puts them there as it sends.
vi.mock('@/lib/outbox/kinds/sessionInput', async original => ({ ...(await original<object>()), enqueueSessionInput: fixture.enqueue,
  holdTurnFile: (file: File, where: { folderChatId: string }) => fixture.place(file, { chatId: where.folderChatId, owner: fixture.owner }) }))
vi.mock('@/lib/voice/voice-consent', () => ({ hasVoiceConsent: () => true, askVoiceConsent: async () => true }))
vi.mock('@/lib/voice/microphone', () => ({ captureMicrophone: fixture.capture }))
// The phone's recent photos, only where a case shows them: one photo, and each pick reads a fresh file of it.
vi.mock('@/mobile/phone-device/recentPhotos', () => ({
  recentPhotosAvailable: () => fixture.photos, askForRecentPhotosOnce: async () => {}, readRecentPhotoThumbnail: async () => null,
  readRecentPhotos: async () => fixture.photos ? [{ id: 'recent-1', version: '1', name: 'recent.png', mime_type: 'image/png' }] : [],
  readRecentPhotoFile: fixture.photo,
}))
vi.mock('@/lib/voice/voice-models', async original => ({
  ...(await original<typeof import('@/lib/voice/voice-models')>()),
  createGatewayVoiceAccess: () => ({
    connect: async () => ({ socket: new CreationVoiceSocket(), model: 'gpt-live-transcribe', release: vi.fn() }),
    dispose: vi.fn(),
  }),
}))

const voicePrompt = '请整理今天的会议纪要'
const group = { chatId: 'fixture-group' }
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
const created = { conversationId: 'created-task', projectId: 'actual-project', title: 'Attachment task', session: { conversationId: 'created-task', projectId: 'actual-project', title: 'Attachment task', supported: true } }
const folderFile = (file: File) => ({ itemId: file.name, name: file.name })
/** The turn's words with its files linked after them (`fileLinkLines`): here no words, only the links. */
const links = (...files: File[]) => files.map(file => `[${file.name}](gugu-file://${file.name})`).join('\n')
// #4561: Codex offers its directory only through the subscription in effect (rows carry its plan), never as bare native rows.
const nativeModel = 'native-model'
const newModel = 'new-model'
const originalModels = {
  harness: 'codex', transport: 'acp', selected: nativeModel, selectedEffort: null, efforts: [],
  harnessState: 'ready', harnessAuth: 'signed-in', selectedCredential: 'credentialed', models: [{ id: nativeModel, name: 'Native model', description: 'ChatGPT Plus', subscription: true, source: 'harness' }],
}
beforeEach(() => {
  fixture.owner = `attachment-page-owner-${++sequence}`
  fixture.empty = false; fixture.offline = false; fixture.onPhone = false; fixture.phone.platform = 'android'; Reflect.deleteProperty(fixture.phone.capabilities, 'text_attachments'); fixture.photos = false
  fixture.photo.mockReset().mockImplementation(async () => new File(['recent photo bytes'], 'recent.png', { type: 'image/png' }))
  fixture.mount.mockReset().mockResolvedValue(undefined)
  for (const mock of [fixture.created, fixture.create, fixture.close, fixture.skills, fixture.chat, fixture.reread, fixture.place, fixture.enqueue, fixture.capture, fixture.saveAvatar]) mock.mockReset()
  fixture.inspectProject.mockReset().mockImplementation(async ({ path }) => ({
    isDirectory: true, isGitRepo: false,
    ...(path === '/fixture' ? { existingProject: { id: 'fixture-project' }, existingFolderPath: path } : {}),
  }))
  fixture.registerProject.mockReset().mockResolvedValue({ success: true, data: { id: 'registered-project' } })
  fixture.models.mockReset().mockResolvedValue(originalModels)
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
  document.documentElement.removeAttribute('data-phone-root')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function render(theme: 'light' | 'dark', inGroup = false) {
  root!.render(<ThemeProvider><LocalizationProvider><SessionUiTheme theme={theme}><MessageProvider locale="zh-CN" translate={translateSessionMessage}>
    {inGroup
      ? <GroupCreationPage group={group} onClose={fixture.close} onCreated={fixture.created} />
      : <CreateSessionPage onCreated={fixture.created} />}
    {createPortal(<NoticeHost />, document.body)}
    <span hidden data-creation-fixture-owner={fixture.owner} />
  </MessageProvider></SessionUiTheme></LocalizationProvider></ThemeProvider>)
}
async function mount(theme: 'light' | 'dark', inGroup = false, needsComposer = true, width = 390, height = 844) {
  await page.viewport(width, height); setLocalePreference('zh-CN'); writeThemePreference(theme)
  followRendererSession('SIGNED_IN', fixture.owner)
  host = document.body.appendChild(document.createElement('div')); host.dataset.phoneShell = ''; host.dataset.taScope = ''
  // Match MainLayout's phone shell boundary and its root mark for sheets outside it; the production CreateSessionPage/ThreadComposer stay real.
  document.documentElement.toggleAttribute('data-phone-root', true)
  host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--ta-panel-bg)'
  root = createRoot(host); render(theme, inGroup)
  const surface = () => document.querySelector<HTMLElement>('[data-testid="agent-watch-create-page"]')
  await until('creation surface', () => !!surface()?.querySelector('[data-testid="phone-task-target-place"]') && (!needsComposer || !!surface()?.querySelector('[data-phone-attachment]')))
  // The place is read (the memory, the mounts) before the page names it; until then the trigger holds the unknown slot.
  await until('place read', () => !surface()?.querySelector('[data-testid="phone-task-target-place"] [data-unknown]'))
  const mounted = surface()!
  if (needsComposer) expect(mounted.querySelector('[contenteditable]')?.getAttribute('aria-label')).toBe('发消息或留空创建')
  expect(mounted.textContent).not.toContain('agentWatch.')
  return mounted
}
async function choose(file: File) {
  const picker = host!.querySelector<HTMLInputElement>('input[type="file"]:not([data-avatar-file])')!
  const selection = new DataTransfer(); selection.items.add(file); picker.files = selection.files
  picker.dispatchEvent(new Event('change', { bubbles: true }))
  await until('original file is staged in the real composer', () => !!host?.querySelector('[data-slot="composer-attachment"]'))
}
async function send() {
  await until('real send control ready', () => host?.querySelector<HTMLButtonElement>('[data-phone-send]')?.disabled === false)
  await page.elementLocator(host!.querySelector<HTMLElement>('[data-phone-send]')!).click()
}

// The task page and group sheet share the desktop form, with touch-sized rows and native sheets.
it('creates an idle agent with the bio separate from the empty draft', async () => {
  const surface = await mount('light')
  await page.elementLocator(surface.querySelector<HTMLInputElement>('.agent-creation-name input')!).fill('山月')
  await page.getByTestId('creation-bio').fill('帮团队整理资料')
  await send()
  await until('created without a first message', () => fixture.created.mock.calls.length === 1)
  expect(fixture.create.mock.calls[0]![1]).toMatchObject({ title: '山月', resident: true, prompt: '' })
  expect(fixture.create.mock.calls[0]![1]).not.toHaveProperty('initialMessageId')
  expect(fixture.chat).toHaveBeenCalledWith(fixture.device.device_id, { projectId: created.projectId, sessionId: created.conversationId })
  await until('private folders refreshed', () => fixture.reread.mock.calls.length === 1)
  expect(fixture.created.mock.calls[0]?.[2]).toBeUndefined()
  expect(fixture.enqueue).not.toHaveBeenCalled()
})

it('keeps an idle agent when opening its folder fails', async () => {
  await mount('light')
  fixture.chat.mockRejectedValueOnce(new Error('unavailable'))
  await send()
  await until('created once', () => fixture.created.mock.calls.length === 1)
  expect(fixture.chat).toHaveBeenCalledTimes(1)
  expect(fixture.reread).not.toHaveBeenCalled()
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.enqueue).not.toHaveBeenCalled()
})

it('explains an older host refusing an empty draft without sending a substitute prompt', async () => {
  const surface = await mount('light')
  fixture.create.mockRejectedValueOnce(Object.assign(new Error('prompt_empty'), { code: 'prompt_empty' }))
  await send()
  await expect.element(page.getByTestId('agent-watch-create-error')).toHaveTextContent('暂不支持留空创建')
  expect(fixture.create).toHaveBeenCalledTimes(1)
  expect(fixture.enqueue).not.toHaveBeenCalled()
  expect(surface.querySelector('[contenteditable]')?.textContent).toBe('')
})

it('submits the edited identity separately from the phone prompt', async () => {
  const surface = await mount('light')
  const name = surface.querySelector<HTMLInputElement>('.agent-creation-name input')!
  await page.elementLocator(name).fill('山月')
  await page.getByTestId('creation-avatar').click()
  await expect.element(page.getByTestId('creation-avatar-picker')).toBeVisible()
  const next = document.querySelector<HTMLButtonElement>('[data-testid="creation-avatar-picker"] button[aria-pressed="false"]')!
  await page.elementLocator(next).click()
  await page.elementLocator(surface.querySelector<HTMLElement>('[contenteditable]')!).fill('整理资料')
  await send()
  await until('the mock host receives the title', () => fixture.create.mock.calls.length === 1)
  expect(fixture.create.mock.calls[0]![1]).toMatchObject({ title: '山月', prompt: '整理资料' })
})

it('saves the introduction when a phone create succeeds on the second send', async () => {
  fixture.onPhone = true; fixture.empty = true
  const surface = await mount('light')
  fixture.create.mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'host_call_timeout' }))
    .mockResolvedValue({ ...created, session: { ...created.session, agent: { userId: 'new-agent' } } })
  await page.getByTestId('creation-bio').fill('帮团队整理资料')
  await page.elementLocator(surface.querySelector<HTMLElement>('[contenteditable]')!).fill('整理资料')
  await send()
  await expect.element(page.getByTestId('agent-watch-create-error')).toBeVisible()
  await send()
  await until('the introduction is saved', () => fixture.saveAvatar.mock.calls.length === 1)
  expect(fixture.saveAvatar.mock.calls[0]).toMatchObject(['new-agent', expect.anything(), { bio: '帮团队整理资料' }])
})

it.each(['light', 'dark'] as const)('%s: the phone omits starter chips and names the computer and folder', async theme => {
  const surface = await mount(theme)
  expect(surface.querySelector('.gg-pane-title')?.textContent).toBe('新建智能体')
  const hero = surface.querySelector<HTMLElement>('[data-testid="agent-watch-create-hero"]')!
  expect(hero.querySelector('[data-testid="creation-avatar"]')).not.toBeNull()
  expect(hero.querySelector('[data-slot="composer-empty-starters"]')).toBeNull()
  expect(hero.querySelector('h1')).toBeNull()
  // The folder's name comes first, then its computer in the muted voice.
  const place = surface.querySelector<HTMLElement>('[data-testid="phone-task-target-place"]')!
  expect(place.tagName).toBe('BUTTON')
  await until('the place is read', () => place.textContent === 'fixtureTest device')
  expect(place.querySelector('.gg-phone-target-device')?.textContent).toBe('Test device')
  expect(getComputedStyle(place.querySelector('.truncate')!).textOverflow).toBe('ellipsis')
  const model = surface.querySelector<HTMLElement>('[data-testid="phone-task-target-model"]')!
  await until('the model is named', () => model.textContent === '默认' && !model.querySelector('[data-unknown]'))
  expect(surface.querySelector('[data-testid="phone-task-target-harness"]')?.textContent).toBe('Codex')
  expect([...surface.querySelectorAll('.creation-field')].map(row => row.getAttribute('data-field')))
    .toEqual(['place', 'harness', 'model', 'expert', 'access'])
  expect(surface.querySelector('[data-field="harness"]')?.getAttribute('aria-label')).toBe('智能体引擎')
  expect(surface.querySelectorAll('[data-required]')).toHaveLength(3)
  expect(surface.querySelector('.creation-required')).toBeNull()
  const bar = surface.querySelector<HTMLElement>('[data-phone-inline-tools] [data-slot="composer-bar"]')!
  const bounds = bar.getBoundingClientRect()
  let edge = bounds.left
  for (const key of ['[data-phone-attachment]', '[contenteditable]', '[data-phone-expressions]', '[data-phone-send]']) {
    const rect = bar.querySelector(key)!.getBoundingClientRect()
    expect(rect.left).toBeGreaterThanOrEqual(edge)
    expect(Math.abs(rect.top + rect.height / 2 - (bounds.top + bounds.height / 2))).toBeLessThan(2)
    edge = rect.right
  }
  expect(edge).toBeLessThanOrEqual(bounds.right)
  await page.screenshot({ path: `__screenshots__/mobile-create-short/form-${theme}.png` })
  await page.getByTestId('phone-task-target-harness').click()
  await expect.element(page.getByRole('radiogroup')).toBeVisible()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.elementLocator(place).click()
  await expect.element(page.getByTestId('phone-task-folder-card')).toBeVisible()
  // The folder's name stands apart from its computer: the page's ink, the computer muted.
  const words = document.querySelector('[data-testid="phone-task-folder"] .gg-phone-place-words')!
  expect(getComputedStyle(words.children[0]!).color).not.toBe(getComputedStyle(words.children[1]!).color)
  pressBack()
  await until('the place picker closed', () => !document.querySelector('[data-testid="phone-task-folder-card"]'))
  expect(model.getBoundingClientRect().top).toBeGreaterThanOrEqual(place.getBoundingClientRect().bottom)
  expect(surface.querySelectorAll('.gg-phone-composer-control:not([data-phone-expressions]):not([data-phone-attachment])')).toHaveLength(0)
  await page.elementLocator(model).click()
  await expect.element(page.getByRole('heading', { name: '智能体和模型', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '关闭', exact: true }).click()
})

it.each([
  [true, 'Codex 在「Test device」上的登录已失效。请在那台电脑上打开咕咕并重新登录，再回来新建。'],
  [false, 'Codex 在「Test device」上还没登录。请在那台电脑上打开咕咕并登录，再回来新建。'],
] as const)('says which computer the selected native model signs in on (expired=%s)', async (expired, message) => {
  fixture.models.mockResolvedValue({
    ...originalModels, harnessState: 'auth-required', harnessAuth: 'signed-out',
    harnessAuthExpired: expired, selectedCredential: 'uncredentialed',
  })
  const surface = await mount('light')
  const notice = () => surface.querySelector('[data-blocker="model_auth_required"]')?.textContent
  await until('the host auth reading reaches the composer notice', () => !!notice())
  expect(notice()).toBe(message)
  expect(fixture.create).not.toHaveBeenCalled()
})

const voiceSurfaces = [
  { name: 'full page', theme: 'light', inGroup: false },
  { name: 'group page', theme: 'dark', inGroup: true },
] as const

// The New agent input is the group chat's: the microphone dictates into the draft, and the draft is sent.
it.each(voiceSurfaces)('voice entry on the $name dictates the first prompt into the draft', async ({ theme, inGroup }) => {
  const stop = vi.fn()
  fixture.capture.mockResolvedValue({ stop })
  const surface = await mount(theme, inGroup)
  const microphone = surface.querySelector<HTMLButtonElement>('[data-voice-microphone]')
  expect(microphone).not.toBeNull()
  await page.elementLocator(microphone!).click()
  await until('the microphone is capturing inside the creation composer', () => fixture.capture.mock.calls.length === 1)
  // 0.3 s at speech level: quiet alone is never transcribed (`realtime-transcription`).
  fixture.capture.mock.calls[0]![1](new Uint8Array(14400).fill(0x22), .5)
  const mic = () => surface.querySelector<HTMLButtonElement>('[data-voice-microphone]')!
  await until('the same microphone is listening', () => mic().hasAttribute('data-listening'))
  await page.elementLocator(mic()).click()
  await until('the dictation lands in the draft', () => surface.querySelector('[contenteditable]')?.textContent === voicePrompt)
  await until('the draft can be sent', () => surface.querySelector<HTMLButtonElement>('[data-phone-send]')?.disabled === false)
  await page.elementLocator(surface.querySelector<HTMLElement>('[data-phone-send]')!).click()
  await until('the first prompt was submitted and accepted', () => fixture.created.mock.calls.length === 1)
  expect(stop).toHaveBeenCalled()
  expect(fixture.create).toHaveBeenCalledExactlyOnceWith(fixture.device.device_id, expect.objectContaining({ prompt: voicePrompt }), false)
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
  await expect.element(notice).toHaveTextContent('未获得麦克风权限')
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
  await page.getByTestId('phone-task-target-model').click()
  const modelButton = () => document.querySelector<HTMLElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="model"]')!
  await page.elementLocator(modelButton()).click()
  const modelRow = `[data-dimension="model"][data-option-id="${nativeModel}"]`
  await until('the current native model is offered', () => !!document.querySelector(modelRow))
  await page.elementLocator(document.querySelector<HTMLElement>(modelRow)!).click()
  await until('the explicitly selected model and its options have been read', () => fixture.models.mock.calls.some(([, , , model]) => model === nativeModel))
  fixture.models.mockClear().mockResolvedValue({
    ...originalModels, models: [...originalModels.models, { id: newModel, name: 'New Model', description: 'ChatGPT Plus', subscription: true, source: 'harness' }],
  })
  await page.elementLocator(modelButton()).click()
  await until('the new host model appears', () => !!document.querySelector(`[data-option-id="${newModel}"]`))
  expect(fixture.models.mock.calls).toEqual([[fixture.device.device_id, 'codex', null, null]])
  expect(document.querySelector(`[data-option-id="${nativeModel}"]`)?.getAttribute('aria-checked')).toBe('true')
})
it('New task shares the one tray: expressions and attachments take the keyboard\'s place in turn', async () => {
  await mount('light')
  const box = (testId: string) => { const rect = host!.querySelector(`[data-testid="${testId}"]`)!.getBoundingClientRect(); return [Math.round(rect.width), Math.round(rect.height)] }
  expect([box('chat-composer-expressions'), box('chat-composer-attach-menu')]).toEqual([[36, 32], [36, 32]])
  const panel = () => host!.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  await page.getByTestId('chat-composer-expressions').click()
  await until('the expressions in the tray', () => !!panel()?.querySelector('[data-testid="chat-composer-expression-panel"]'))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await page.getByTestId('chat-composer-attach-menu').click()
  const sheet = page.getByTestId('chat-composer-attach-panel')
  await expect.element(sheet).toBeVisible()
  expect(panel()?.contains(sheet.element()), 'the attachments replace the expressions in the same tray').toBe(true)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(['photos', 'camera', 'file'].map(entry => !!sheet.element().querySelector(`[data-testid="chat-composer-attach-${entry}"]`))).toEqual([true, true, true])
})
it('C F45–46: new-agent sheets use the measured phone viewport and existing choices', async () => {
  await mount('light', false, true, 348, 694)
  expect([window.innerWidth, window.innerHeight]).toEqual([348, 694])
  const cases = [
    ['phone-task-target-place', 'phone-task-folder-card', 'F45'],
    ['phone-task-target-model', 'agent-watch-create-controls-sheet', 'F46'],
  ]
  for (const [trigger, sheet, ref] of cases) {
    await page.getByTestId(trigger).click()
    const locator = page.getByTestId(sheet)
    await expect.element(locator).toBeVisible()
    const panel = locator.element()
    await waitForEntranceSettled(panel)
    const box = panel.getBoundingClientRect()
    expect([box.left, window.innerWidth - box.right, window.innerHeight - box.bottom]).toEqual([8, 8, 8])
    const bodyRow = panel.querySelector<HTMLElement>('.gg-phone-composer-choice')!
    expect(bodyRow, 'a real body row is mounted inside the phone sheet').not.toBeNull()
    const { fontSize, lineHeight } = getComputedStyle(bodyRow)
    expect([fontSize, lineHeight], 'the actual phone shell and portal must not restore 16/24').toEqual(['15px', '20px'])
    const stage = import.meta.env.VITE_PHONE_CHAT_ACTIONS_CAPTURE
    if (stage) await page.screenshot({ path: `__screenshots__/phone-chat-actions/${stage}/C-${ref}-348x694.png` })
    await page.getByTestId(sheet + '-close').click()
    await expect.element(locator).not.toBeInTheDocument()
  }
})

it.each([false, true])('New agent (in a group: %s): the keys stay aligned while the editor expands or collapses', async inGroup => {
  await mount('light', inGroup)
  const composer = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-page"] [data-slot="composer"]')!
  await act(async () => writeComposer(composer.querySelector('[contenteditable]'), 'One\nTwo\nThree\nFour'))
  await until('Expand is offered', () => !!composer.querySelector('[data-phone-editor-toggle]'))
  await Promise.allSettled(composer.getAnimations({ subtree: true }).map(animation => animation.finished))
  const keys = () => ['[data-phone-attachment]', '[data-phone-editor-toggle]', '[data-phone-expressions]', '[data-phone-send]'].map(selector => composer.querySelector(selector)!.getBoundingClientRect())
  const before = keys()
  expect(before.map(box => [Math.round(box.width), Math.round(box.height)])).toEqual(Array(4).fill([36, 32]))
  let misalignment = 0
  for (const step of ['expand', 'collapse']) {
    await act(async () => composer.querySelector<HTMLElement>('[data-phone-editor-toggle]')!.click())
    const started = performance.now()
    while (performance.now() - started < 600) {
      await new Promise(requestAnimationFrame)
      const row = keys()
      for (const [index, box] of row.entries()) {
        misalignment = Math.max(misalignment, Math.abs(box.top - row[0]!.top))
        if (index) expect(box.left).toBeGreaterThanOrEqual(row[index - 1]!.right - 1)
      }
    }
    expect(composer.hasAttribute('data-phone-expanded'), step).toBe(step === 'expand')
  }
  expect(misalignment).toBeLessThan(1)
  expect(keys().map(box => [box.left, box.top])).toEqual(before.map(box => [box.left, box.top]))
})
// A recent photo is ticked exactly while the draft holds the file it became: untick, the chip's ×, an edit (the edited
// image is still that photo), a fresh pick and the first turn's send all agree with the draft.
it('a recent photo on the New agent page is ticked exactly while its file is in the draft', async () => {
  fixture.photos = true
  await mount('dark')
  await page.getByTestId('chat-composer-attach-menu').click()
  const photo = () => document.querySelector<HTMLButtonElement>('.gg-phone-recent-photo')
  await until('the recent photo in the tray', () => !!photo())
  const chips = () => host!.querySelectorAll('[data-slot="composer-attachment"]').length
  const draft = () => composerDrafts.forKey(mobileCreationDraftKey(fixture.owner)).pending.map(item => item.file)
  const ticked = (on: boolean, count: number, why: string) => until(why, () => photo()?.getAttribute('aria-pressed') === String(on) && chips() === count)
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'picked: ticked and in the draft')
  await page.elementLocator(photo()!).click(); await ticked(false, 0, 'unticked: out of the draft')
  expect(draft()).toEqual([])
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'picked again')
  await page.elementLocator(host!.querySelector<HTMLElement>('[data-slot="composer-attachment-remove"]')!).click()
  await ticked(false, 0, 'its chip removed: the tick goes with it')
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'picked once more, to edit')
  const opened = vi.fn<(item: ImageViewerItem) => void>()
  const unregister = registerImageViewerHost(({ items, index }) => opened(items[index]!))
  try {
    await page.elementLocator(host!.querySelector<HTMLElement>('[data-slot="composer-attachment"]')!).click()
    await opened.mock.lastCall![0].replace!(new File(['edited bytes'], 'edited.png', { type: 'image/png' }), '')
  } finally { unregister() }
  await until('the edit is in the draft', () => draft()[0]?.name === 'edited.png')
  await ticked(true, 1, 'edited: still ticked')
  await page.elementLocator(photo()!).click(); await ticked(false, 0, 'the edit taken back by its tile, with no original left behind')
  expect(draft()).toEqual([])
  await page.elementLocator(photo()!).click(); await ticked(true, 1, 'a fresh pick of the same photo')
  const sent = draft()[0]!
  expect(sent).toBe(await fixture.photo.mock.results.at(-1)!.value)
  await send()
  await until('the first turn is sent', () => fixture.created.mock.calls.length === 1)
  expect(fixture.place).toHaveBeenCalledExactlyOnceWith(sent, expect.anything())
  expect(fixture.photo).toHaveBeenCalledTimes(4)
})
it.each(['light', 'dark'] as const)('%s: New task opens its picker without a draft, retains a File and removes it without creating', async theme => {
  await mount(theme)
  const attach = host!.querySelector<HTMLElement>('[data-phone-attachment]')!
  expect(attach.closest('[data-slot="composer"]')).not.toBeNull()
  expect(host!.querySelector('[data-testid="phone-attachment-menu"]')).toBeNull()
  expect(host!.querySelector('[contenteditable]')?.textContent).toBe('')
  const picker = host!.querySelector<HTMLInputElement>('input[type="file"]:not([data-avatar-file])')!, click = vi.spyOn(picker, 'click').mockImplementation(() => {})
  // The chat's one tray: photos, camera and File, and File is this page's own picker.
  await page.elementLocator(attach).click(); await page.getByTestId('chat-composer-attach-file').click(); expect(click).toHaveBeenCalledTimes(1)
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
    expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(edited, second), queued: false, id: `${created.conversationId}:creation:0` })
  } finally {
    unregister()
  }
})
it('a first turn with files: the session is made with none, then the turn is sent, its files to go into its DM; a send that failed retries into the same session', async () => {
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
  expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(file), queued: false, id: `${created.conversationId}:creation:0` })
  // onCreated(device, session, firstPrompt, result): the first turn is the one the outbox took.
  expect(fixture.created.mock.calls[0]![2]).toMatchObject({ id: 'first-input', text: '' })
})

it('on a phone, a first turn with files goes under the id its creation carried, a UUID: a phone takes no other', async () => {
  fixture.onPhone = true; fixture.empty = true
  fixture.create.mockResolvedValue({ ...created, chatId: 'phone-dm', session: { conversationId: created.conversationId, supported: true } })
  await mount('dark')
  const file = new File(['sales'], 'sales.csv', { type: 'text/csv' })
  fixture.place.mockRejectedValueOnce(new Error('Upload disconnected'))
  await choose(file); writeComposer(host!.querySelector<HTMLElement>('[contenteditable]')!, 'Which products fall?'); await send()
  await until('the failed try is back in the box', () => !!host?.querySelector('[role="alert"]') && !!host?.querySelector('[data-slot="composer-attachment"]'))
  await send()
  await until('the first turn was sent', () => fixture.created.mock.calls.length === 1)
  expect(fixture.create).toHaveBeenCalledTimes(1)
  const { initialMessageId } = fixture.create.mock.calls[0]![1] as SessionpageSessionCreateRequest
  expect(initialMessageId).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.phone.device_id, sessionId: created.conversationId, text: `Which products fall?\n\n${links(file)}`, queued: false, id: initialMessageId })
})

it('on an iPhone whose agent reads text, a table goes with the first turn and a picture is refused before a session is made', async () => {
  fixture.onPhone = true; fixture.empty = true; fixture.phone.platform = 'ios'; Object.assign(fixture.phone.capabilities, { text_attachments: 1 })
  fixture.create.mockResolvedValue({ ...created, chatId: 'phone-dm', session: { conversationId: created.conversationId, supported: true } })
  await mount('dark')
  const file = new File(['sales'], 'sales.csv', { type: 'text/csv' }), photo = new File(['photo'], 'photo.png', { type: 'image/png' })
  await choose(file); await choose(photo); writeComposer(host!.querySelector<HTMLElement>('[contenteditable]')!, 'Which products fall?'); await send()
  await until('the reason is said', () => !!host?.querySelector('[role="alert"]')?.textContent?.includes(sessionFlowText('errors.phoneReadsTextOnly')))
  expect(fixture.create).not.toHaveBeenCalled()
  await until('both files are back', () => host!.querySelectorAll('[data-slot="composer-attachment"]').length === 2)
  await act(async () => { [...host!.querySelectorAll('[data-slot="composer-attachment"]')].at(-1)!.querySelector<HTMLButtonElement>('button[aria-label]')!.click() })
  await until('the picture is gone', () => host!.querySelectorAll('[data-slot="composer-attachment"]').length === 1)
  await send()
  await until('the first turn was sent', () => fixture.created.mock.calls.length === 1)
  expect(fixture.enqueue.mock.calls[0]![0].text).toBe(`Which products fall?\n\n${links(file)}`)
})

it('on an iPhone from before its agent read files, a first turn with files says so before a session is made and keeps its words and files', async () => {
  fixture.onPhone = true; fixture.empty = true; fixture.phone.platform = 'ios'
  await mount('dark')
  await choose(new File(['sales'], 'sales.csv', { type: 'text/csv' })); writeComposer(host!.querySelector<HTMLElement>('[contenteditable]')!, 'Which products fall?'); await send()
  await until('the reason is said', () => !!host?.querySelector('[role="alert"]')?.textContent?.includes(sessionFlowText('errors.phoneReadsNoFiles')))
  await until('the file is back in the box', () => !!host?.querySelector('[data-slot="composer-attachment"]'))
  expect(host!.querySelector('[contenteditable]')!.textContent).toBe('Which products fall?')
  expect(fixture.create).not.toHaveBeenCalled(); expect(fixture.enqueue).not.toHaveBeenCalled()
  // A long paste stays words there, so it can go.
  const long = 'x'.repeat(PASTED_TEXT_AS_FILE_MIN_CHARS + 1)
  await act(async () => pasteText(host!.querySelector('[contenteditable]')!, long))
  await until('the pasted words are in the box', () => !!host!.querySelector('[contenteditable]')!.textContent?.includes(long))
  expect(host!.querySelectorAll('[data-slot="composer-attachment"]')).toHaveLength(1)
})

it('in a group, files with no words: the agent is born in that group, so they go into its folder, ❌ the agent\'s DM', async () => {
  const sheet = await mount('dark', true)
  const file = new File(['group bytes'], 'brief.txt', { type: 'text/plain' })
  // The sheet is drawn over the page (a portal), not in the page's host.
  const picker = sheet.querySelector<HTMLInputElement>('input[type="file"]:not([data-avatar-file])')!
  const selection = new DataTransfer(); selection.items.add(file); picker.files = selection.files
  picker.dispatchEvent(new Event('change', { bubbles: true }))
  await until('the sheet staged the file', () => !!sheet.querySelector('[data-slot="composer-attachment"]'))
  await until('the sheet can send', () => sheet.querySelector<HTMLButtonElement>('[data-phone-send]')?.disabled === false)
  await page.elementLocator(sheet.querySelector<HTMLElement>('[data-phone-send]')!).click()
  await until('the first turn was sent', () => fixture.created.mock.calls.length === 1)
  expect(fixture.place.mock.calls).toEqual([[file, { chatId: group.chatId, owner: fixture.owner }]])
  expect(fixture.chat).not.toHaveBeenCalled()
  expect(fixture.enqueue).toHaveBeenCalledExactlyOnceWith({ deviceId: fixture.device.device_id, sessionId: created.conversationId, text: links(file), queued: false, id: `${created.conversationId}:creation:0` })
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

it.each([false, true])('uses one title, a row each for place and model, and the two draft keys inline (group=%s)', async inGroup => {
  const surface = await mount('light', inGroup, true, 320)
  // In a group the page is a sheet: measure once it has slid in (mid-slide its offset is fractional).
  const sheet = surface.closest('.gg-sheet-content')
  if (sheet) await waitForEntranceSettled(sheet)
  expect(surface.querySelector('.gg-pane-title,[role="heading"],h2')?.textContent).toBe('新建智能体')
  const place = surface.querySelector('[data-testid="phone-task-target-place"]')!.getBoundingClientRect()
  const model = surface.querySelector('[data-testid="phone-task-target-model"]')!.getBoundingClientRect()
  expect([place.height, model.height]).toEqual([44, 44])
  const harness = surface.querySelector('[data-testid="phone-task-target-harness"]')!.getBoundingClientRect()
  expect([harness.top, model.top, model.left]).toEqual([place.bottom, harness.bottom, place.left])
  const smile = surface.querySelector('[data-phone-expressions]')!.getBoundingClientRect()
  const plus = surface.querySelector('[data-phone-attachment]')!.getBoundingClientRect()
  expect(smile.top).toBe(plus.top)
  expect(plus.right).toBeLessThanOrEqual(320)
  expect(surface.querySelector('[data-slot="composer-empty-starters"]')).toBeNull()
  expect(surface.querySelector('[data-testid="creation-avatar"]')).not.toBeNull()
  const bar = surface.querySelector('[data-slot="composer-bar"]')!.getBoundingClientRect()
  expect(bar.top).toBeGreaterThan(model.bottom)
  expect(bar.bottom).toBeLessThanOrEqual(window.innerHeight)
  expect(plus.left).toBeGreaterThanOrEqual(bar.left)
  expect(smile.right).toBeLessThanOrEqual(bar.right)
  await page.elementLocator(surface.querySelector<HTMLElement>('[contenteditable]')!).fill('整理资料')
  expect(fixture.create).not.toHaveBeenCalled()
  const key = mobileCreationDraftKey(fixture.owner, inGroup ? group.chatId : undefined)
  expect(composerDrafts.get(key)).toBe('整理资料')
  if (inGroup) expect(composerDrafts.get(mobileCreationDraftKey(fixture.owner))).toBe('')
})

it('back closes the folder or model picker and the full group page one layer at a time', async () => {
  const pageBody = await mount('light', true, true, 375)
  const frame = pageBody.closest('[data-testid="phone-group-agent-sheet"]')!
  expect(frame.getAttribute('data-sheet-fullscreen')).toBe('true')
  const header = pageBody.querySelector<HTMLElement>('[data-phone-header-row]')!
  const back = header.querySelector<HTMLButtonElement>('button')!
  const rowBox = header.getBoundingClientRect()
  const buttonBox = back.getBoundingClientRect()
  const glyph = back.querySelector('svg')!.getBoundingClientRect()
  expect(rowBox.height).toBe(52)
  expect([buttonBox.width, buttonBox.height, glyph.width, glyph.height]).toEqual([44, 44, 20, 20])
  expect(buttonBox.top - rowBox.top).toBeCloseTo(4, 0)
  await page.getByTestId('phone-task-target-place').click()
  await expect.element(page.getByTestId('phone-task-folder-card')).toBeVisible()
  pressBack()
  await until('only the folder menu closed', () => !document.querySelector('[data-testid="phone-task-folder-card"]'))
  expect(fixture.close).not.toHaveBeenCalled()
  expect(pageBody.isConnected).toBe(true)
  await page.getByTestId('phone-task-target-model').click()
  const model = document.querySelector<HTMLElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="model"]')!
  await page.elementLocator(model).click()
  await until('group model list', () => !!document.querySelector(`[data-option-id="${nativeModel}"]`))
  pressBack()
  await until('back at work options', () => !!document.querySelector('[data-testid="agent-watch-create-options-drill"]'))
  expect(fixture.close).not.toHaveBeenCalled()
  pressBack()
  await until('back at group creation', () => !document.querySelector('[data-testid="agent-watch-create-options-drill"]'))
  expect(fixture.close).not.toHaveBeenCalled()
  pressBack()
  expect(fixture.close).toHaveBeenCalledOnce()
})

it.each([false, true])('without a folder, sending asks for one; cancel keeps draft, choose sends once (group=%s)', async inGroup => {
  fixture.empty = true
  const surface = await mount('light', inGroup, false)
  const editor = surface.querySelector<HTMLElement>('[contenteditable]')
  expect(editor).not.toBeNull()
  await page.elementLocator(editor!).fill('保留这条草稿')
  await until('send can ask for a folder', () => surface.querySelector<HTMLButtonElement>('[data-phone-send]')?.disabled === false)
  const submit = () => page.elementLocator(surface.querySelector<HTMLElement>('[data-phone-send]')!).click()
  await submit()
  expect(fixture.create).not.toHaveBeenCalled()
  await page.getByTestId('phone-task-folder-card-close').click()
  expect(editor?.textContent).toBe('保留这条草稿')
  expect(fixture.registerProject).not.toHaveBeenCalled()
  await submit()
  // The folder exists in the host's normal picker but is not registered yet (actual host: folder_not_in_project).
  fixture.create.mockImplementationOnce(async (_device, input: SessionpageSessionCreateRequest) => {
    if (input.projectId !== 'registered-project') throw new Error('folder_not_in_project')
    return created
  })
  await page.getByRole('button', { name: '使用这个文件夹' }).click()
  await until('a request for the new session', () => fixture.create.mock.calls.length === 1)
  expect(fixture.create).toHaveBeenCalledExactlyOnceWith('attachment-device', expect.objectContaining({
    prompt: '保留这条草稿', projectId: 'registered-project', cwd: '/work/selected',
  }), false)
  expect(fixture.registerProject).toHaveBeenCalledExactlyOnceWith({
    type: 'local', path: '/work/selected', name: 'selected',
    initGitRepository: false, createDirectory: false, allowNonGit: true,
  })
  expect(fixture.registerProject.mock.invocationCallOrder[0]!).toBeLessThan(fixture.create.mock.invocationCallOrder[0]!)
  await until('one creation after explicit choice', () => fixture.created.mock.calls.length === 1)
  expect(fixture.mount).toHaveBeenCalledTimes(inGroup ? 1 : 0)
  if (inGroup) expect(fixture.mount).toHaveBeenCalledWith({ chatId: group.chatId, deviceId: 'attachment-device', path: '/work/selected' })
})

it('a folder the host no longer admits leaves the draft and never requests a session', async () => {
  fixture.inspectProject.mockResolvedValueOnce({ isDirectory: false, isGitRepo: false })
  const surface = await mount('light')
  const editor = surface.querySelector<HTMLElement>('[contenteditable]')!
  await page.elementLocator(editor).fill('这句不能丢')
  await send()
  await expect.element(page.getByTestId('agent-watch-create-error')).toHaveTextContent('无法在该设备上打开文件夹')
  await expect.element(page.elementLocator(editor)).toHaveTextContent('这句不能丢')
  expect(fixture.registerProject).not.toHaveBeenCalled()
  expect(fixture.create).not.toHaveBeenCalled()
})

it.each([false, true])('no usable computer or configured phone tells the truth (group=%s)', async inGroup => {
  fixture.empty = true; fixture.offline = true
  const surface = await mount('dark', inGroup, false)
  // The input stays (as on the desktop); nothing stands in for the missing computer, and the page says why.
  expect(surface.querySelector('[contenteditable]')).not.toBeNull()
  await until('offline language', () => surface.textContent?.includes('没有在线电脑') === true)
  expect(surface.textContent).not.toContain('这台电脑')
  expect(fixture.create).not.toHaveBeenCalled()
})


it('does not dispatch through a rejected group mount or consume the draft', async () => {
  fixture.empty = true
  fixture.mount.mockRejectedValueOnce(new Error('Denied'))
  const surface = await mount('light', true, false)
  const editor = surface.querySelector<HTMLElement>('[contenteditable]')!
  await page.elementLocator(editor).fill('保留这条草稿')
  await page.elementLocator(surface.querySelector<HTMLElement>('[data-phone-send]')!).click()
  await page.getByRole('button', { name: '使用这个文件夹' }).click()
  await expect.element(page.getByTestId('phone-task-folder-card').getByRole('alert')).toBeVisible()
  expect(editor.textContent).toBe('保留这条草稿')
  expect(fixture.create).not.toHaveBeenCalled()
})

it('typing on a short phone keeps the form anchored and the lower rows scrollable', async () => {
  const surface = await mount('light')
  const hero = surface.querySelector<HTMLElement>('[data-testid="agent-watch-create-hero"]')!
  const avatar = hero.querySelector<HTMLElement>('[data-testid="creation-avatar"]')!
  const viewport = hero.parentElement!
  const editor = surface.querySelector<HTMLElement>('[contenteditable]')!
  await expect.element(page.elementLocator(avatar)).toBeVisible()
  await until('model defaults loaded before opening the keyboard', () =>
    surface.querySelector('[data-testid="phone-task-target-model"]')?.textContent === '默认')
  const positions = () => [avatar, hero.querySelector('.agent-creation-name input')!, surface.querySelector('.creation-field')!].map(el => el.getBoundingClientRect().top)
  const before = positions()
  await page.viewport(390, 520)
  await page.elementLocator(editor).fill('帮我整理这些笔记。')
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  await page.screenshot({ path: '__screenshots__/mobile-create-short/new-agent-390x520.png' })

  expect(positions()).toEqual(before)
  expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight)
  const visible = viewport.getBoundingClientRect()
  const picture = avatar.getBoundingClientRect()
  expect(picture.height === 0 || (picture.top >= visible.top && picture.bottom <= visible.bottom),
    `avatar interval [${picture.top}, ${picture.bottom}], thread viewport [${visible.top}, ${visible.bottom}]`).toBe(true)
  expect(editor.getBoundingClientRect().bottom).toBeLessThanOrEqual(surface.getBoundingClientRect().bottom)
  expect(editor.textContent).toBe('帮我整理这些笔记。')
  expect(fixture.create).not.toHaveBeenCalled()
  await page.viewport(390, 844)
  await expect.element(page.elementLocator(avatar)).toBeVisible()
})

// shuxue 12-21 (work msg:1e825f19): with the expressions open, the keyboard key changed the top of the page. The tray
// takes the keyboard's place, so both leave the hero the same room, and the hero they show is the same, and fits.
it('the expressions tray and the keyboard in its place leave the New agent page the same hero', async () => {
  const surface = await mount('light', false, true, 390, 680)
  const hero = surface.querySelector<HTMLElement>('[data-testid="agent-watch-create-hero"]')!
  const room = hero
  const seen = () => ({
    avatar: getComputedStyle(hero.querySelector('[data-testid="creation-avatar"]')!).display !== 'none',
    top: hero.getBoundingClientRect().top,
    fits: room.scrollHeight <= room.clientHeight,
  })
  const panel = () => host!.querySelector<HTMLElement>('[data-testid="chat-composer-phone-panel"]')
  await page.getByTestId('chat-composer-expressions').click()
  await until('the expressions in the tray', () => !!panel()?.querySelector('[data-testid="chat-composer-expression-panel"]'))
  await Promise.all(panel()!.getAnimations().map(animation => animation.finished))
  const tray = panel()!.getBoundingClientRect().height
  const roomWithTray = room.clientHeight
  const withTray = seen()
  await page.getByTestId('chat-composer-expressions').click()
  await until('the tray gave its place back', () => !panel())
  // The keyboard rising in the tray's place: the phone shell shrinks by its height.
  await page.viewport(390, 680 - tray)
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  expect(Math.abs(room.clientHeight - roomWithTray), 'the keyboard leaves the hero the room the tray did').toBeLessThanOrEqual(1)
  expect(seen()).toEqual({ ...withTray, fits: true })
  expect(withTray.fits, 'the hero under the tray is not cut off').toBe(true)
})
