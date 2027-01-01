// @vitest-environment jsdom
import { act } from 'react'
import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionCreateModels, SessionpageSessionCreateOptions } from '@gugu/session-core/session-record/contract'
import { MachinesPage } from '@/components/session-watch/MachinesPage'
import { ProjectsPage } from '@/mobile/agent-watch/ProjectsPage'
import { CreateSessionPage, GroupCreationPage } from '../../../apps/desktop/src/mobile/agent-watch/CreateSessionPage'
import { expertCatalog, type Expert } from '@/lib/experts'
import { expertChoices } from '@renderer/features/sessions/expert-choice'
import { composerDrafts } from '../../../apps/desktop/src/session/renderer/features/sessions/composer-drafts'
import { mobileCreationDraftKey } from '../../../apps/desktop/src/mobile/agent-watch/create-session-draft'
import { clickElement, createNode, createReactHarness, deferred, typeInto } from '../../support/testHarness'
import { until } from '../../support/awaitCondition'
import { readComposer, writeComposer } from '../../support/composerEditor'
import { myMounts } from '../../../apps/desktop/src/lib/groups/groupMounts'
import { publishChatSummaries } from '../../../apps/desktop/src/lib/chatSummariesBridge'
import { installOwnedAgentEntry } from '../../../apps/desktop/src/lib/ownedAgentConversation'
import { freshReplicaAccount } from '../../support/replicaAccount'
import { setLocalePreference } from '../../../apps/desktop/src/i18n'
import { translateSessionMessage } from '../../../apps/desktop/src/session/renderer/localization/locale-store'

// The cloud computer entry beside the folders reads billing; its own test is desktop/cloudComputerTrial.
vi.mock('@/components/cloudComputer/entry', () => ({ useCloudComputerEntry: () => null, openCloudComputerOnPhone: vi.fn() }))
vi.mock('@/lib/experts', async original => {
  const { replica } = await import('@/lib/replica')
  return {
    ...await original<object>(),
    expertCatalog: replica({ name: 'createGateExperts', scope: 'account', fresh: Infinity,
      read: async () => ({ experts: [], byId: {}, usedAt: {} }) }),
  }
})

const rpc = vi.hoisted(() => ({ options: vi.fn(), models: vi.fn(), create: vi.fn(), place: vi.fn() }))
// The page reads the remembered folder from the account's own settings: none here (❌ a read to the network, refused and
// retried, that keeps the place unread for seconds).
const settingsRead = vi.hoisted(() => ({ read: async (): Promise<Record<string, unknown>> => ({}) }))
// Picking a folder remembers it in the same row: the row as the server saves it, on what was read.
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(), readUserSettingsConfig: () => settingsRead.read(),
  updateUserSettingsKey: async (_client: unknown, _user: string, scope: string, key: string, edit: (value: unknown) => unknown) => {
    const config: Record<string, unknown> = await settingsRead.read().catch(() => ({}))
    return { scope, config: { ...config, [key]: edit(config[key]) }, updated_at: new Date(0).toISOString() }
  } }))
vi.mock('../../../apps/desktop/src/lib/attachmentsEndpoint', async (original) => ({
  ...(await original<object>()),
  placeFolderFile: (file: File, to: { chatId: string }) => rpc.place(file, to),
}))
vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', () => ({
  ensureAgentHomeImported: async () => undefined,
}))

vi.mock('../../../apps/desktop/src/store/auth', async (original) => ({
  ...(await original<typeof import('../../../apps/desktop/src/store/auth')>()),
  useAuth: () => ({ user: { id: 'create-gate-owner' } }),
}))
const invite = vi.hoisted(() => ({ ask: vi.fn() }))
vi.mock('../../../apps/desktop/src/lib/groups/inviteConfirm', async (original) => ({ ...await original<object>(), confirmNewAgent: invite.ask }))
vi.mock('../../../apps/desktop/src/components/session-watch/useMachineLabel', () => ({
  useMachineLabel: () => ({ label: () => 'This phone', isHome: () => false }),
}))
// 新建页从设备目录里挑机器(DESIGN 4a):每一格把要测的那台放进目录。
const store = vi.hoisted(() => ({ devices: [] as import('@gugu/core/shared/types/chat').Device[], loading: false, error: null as string | null, refresh: vi.fn(async () => undefined) }))
vi.mock('../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: store.devices, phones: [], loading: store.loading, error: store.error, refresh: store.refresh }) }))
// The folder browser lists a computer's folders over device RPC; here it offers one folder to pick.
vi.mock('../../../apps/desktop/src/components/RemoteFolderPicker', async () => {
  const { createElement } = await import('react')
  return { RemoteFolderPicker: ({ onSelect }: { onSelect: (path: string) => void }) => createElement('button', {
    'data-testid': 'browse-pick-folder', onClick: () => onSelect('/work/build'),
  }, 'build') }
})
vi.mock('../../../apps/desktop/src/hooks/useWakeCloudComputer', () => ({
  useCloudComputerWake: () => ({ issue: null, dropped: false, retry: vi.fn() }),
}))
// A stand-in list with one pick; `modelList.real` draws the product's own.
const modelList = vi.hoisted(() => ({ real: false }))
vi.mock('../../../apps/desktop/src/components/session-watch/ModelChoices', async (original) => {
  const { createElement } = await import('react')
  const actual = await original<typeof import('../../../apps/desktop/src/components/session-watch/ModelChoices')>()
  return { ModelChoices: (props: Parameters<typeof actual.ModelChoices>[0]) => modelList.real ? createElement(actual.ModelChoices, props) : createElement('button', {
    'data-testid': 'pick-own-default', onClick: () => props.onPick(null),
  }, 'Own default') }
})
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class SessionpageRpcError extends Error { readonly code = 'test' },
  fetchCreateOptions: rpc.options,
  fetchCreateModels: rpc.models,
  createSession: rpc.create,
  machineRpc: () => ({ projects: {
    inspectProjectPath: async ({ path }: { path: string }) => ({
      isDirectory: true, existingProject: { id: 'desktop-project' }, existingFolderPath: path,
    }),
    listProjectFolders: async () => ({ success: true, data: [{ kind: 'root', path: '/work/build' }] }),
  } }),
}))

const options: SessionpageSessionCreateOptions = {
  projects: [{ id: 'phone-project', name: 'Phone task', path: '/phone-project' }],
  harnesses: [{ id: 'pi', name: 'Pi', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: ['read-only'] }],
  lastUsed: null,
}
const device: Device = {
  device_id: 'create-gate-phone', label: 'Phone', hostname: 'phone', platform: 'android', status: 'online',
  is_online: true, last_seen_at: '2026-10-21T00:00:00.000Z',
  capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 },
}
let harness: ReturnType<typeof createReactHarness>
const pageOn = (on: Device, props: Omit<Parameters<typeof CreateSessionPage>[0], 'onBack'> & { onBack?: () => void }) => {
  store.devices = [on]
  return createNode(CreateSessionPage, props)
}
let removeOwnedAgentEntry: () => void
const scrollTo = Element.prototype.scrollTo
beforeEach(async () => {
  invite.ask.mockReset().mockResolvedValue({ confirmed: false })
  settingsRead.read = async () => ({})
  store.error = null
  store.loading = false
  store.refresh.mockClear()
  await freshReplicaAccount('create-gate-owner')
  removeOwnedAgentEntry = installOwnedAgentEntry({ owns: peer => peer === 'my-agent', open: () => false })
  const chats = [
    { id: 'task-dm', kind: 'dm', peer_user_id: 'my-agent', path: '/work/build' },
    { id: 'group-1', kind: 'group', path: '/work/build' },
    { id: 'group-2', kind: 'group', path: '/work/build' },
    { id: 'other-group', kind: 'group', path: '/work/group-only' },
    { id: 'human-dm', kind: 'dm', peer_user_id: 'friend', path: '/work/private-only' },
  ]
  publishChatSummaries(chats.map(chat => ({ ...chat, first_unread: null, calls: 0 })))
  myMounts.set([], chats.map(chat => ({
    chatId: chat.id, deviceId: device.device_id, path: chat.path, createdAt: '2026-12-04T10:00:00.000Z',
  })))

  harness = createReactHarness()
  setLocalePreference('zh-CN')
  Element.prototype.scrollTo = () => undefined
  composerDrafts.set(mobileCreationDraftKey('create-gate-owner'), '')
  composerDrafts.set(mobileCreationDraftKey('create-gate-owner', 'group-1'), '')
  rpc.options.mockReset()
  rpc.models.mockReset().mockResolvedValue({ harness: 'pi', models: [], efforts: [], selected: null, selectedEffort: null })
  rpc.create.mockReset().mockResolvedValue({ conversationId: 'made', projectId: 'phone-project', title: 'Task', session: { conversationId: 'made', supported: true } })
  rpc.place.mockReset().mockImplementation(async (file: File) => folderFile(file))
})
afterEach(() => {
  harness.cleanup()
  removeOwnedAgentEntry()
  publishChatSummaries([])
  Element.prototype.scrollTo = scrollTo
})
function folderFile(file: File) {
  return { itemId: file.name, name: file.name }
}
const form = () => harness.container
const input = () => form().querySelector<HTMLElement>('[data-testid="prompt-editor"]')!
const send = () => form().querySelector<HTMLButtonElement>(`button[aria-label="${translateSessionMessage('composer.sendMessage')}"]`)!
async function write(text: string) {
  await act(async () => { writeComposer(input(), text) })
}

async function pickCodex() {
  await act(async () => { form().querySelector<HTMLButtonElement>('[data-testid="phone-task-target-model"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="harness"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-dimension="harness"][data-option-id="codex"]')!.click() })
}
async function pickOwnDefault() {
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="model"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="pick-own-default"]')!.click() })
}
describe('phone first-send host readiness', () => {
  // The real composer forwards the phone tray only in the phone shell.
  beforeEach(() => vi.stubGlobal('innerWidth', 348))
  afterEach(() => vi.unstubAllGlobals())

  const remote: Device = { ...device, platform: 'linux', capabilities: { terminals: [], runtimes: ['codex', 'claude'] } }
  const prepareCodex = (signedIn = false, platformModel = 'platform:available-model', supportsExpert?: boolean) => {
    rpc.options.mockResolvedValue({
      ...options, supportsExpert,
      harnesses: ['claude', 'codex'].map((id) => ({ ...options.harnesses[0]!, id, name: id === 'codex' ? 'Codex' : 'Claude Code' })),
      lastUsed: { projectId: 'phone-project', harness: 'claude', sessionView: 'general', permissionMode: null, model: null, effort: null },
    })
    rpc.models.mockImplementation(async (_device: string, harness: string) => ({
      harness, transport: 'acp', selected: 'own-model', selectedEffort: null, efforts: [],
      harnessState: 'ready', harnessReason: null, guguReason: null,
      selectedCredential: signedIn ? 'credentialed' : 'uncredentialed', harnessAuth: signedIn ? 'signed-in' : 'signed-out',
      models: [
        { id: 'own-model', name: 'Own model', source: 'harness' },
        { id: platformModel, name: 'Available model', source: 'gugu' },
      ],
    }))
  }

  function seedExperts() {
    const key = mobileCreationDraftKey('create-gate-owner')
    const copy: Expert = {
      id: 'copy-id', name: 'Reviewer', profession: 'Reviewer', category: 'engineering', description: '', tags: [],
      quickPrompts: ['Review this change'], summary: null, avatar: null, mine: false,
      marketId: 'reviewer', installedVersion: '1.0.0', market: null, localized: {},
    }
    const writer: Expert = { ...copy, id: 'mine', name: 'Writer', tags: ['blog'], mine: true, marketId: null, installedVersion: null }
    const experts = [writer, copy]
    expertCatalog.set([], { experts, byId: Object.fromEntries(experts.map(row => [row.id, row])), usedAt: { [copy.id]: '2026-12-01T00:00:00Z' } })
    onTestFinished(() => expertChoices.clear())
    return { key, copy }
  }

  function chooseExpert() {
    const { key, copy } = seedExperts()
    expertChoices.set(key, { ...copy, id: 'market:reviewer', installedVersion: null })
    return key
  }

  it('picks recent individual experts, switches by tag and selects none without touching the draft', async () => {
    prepareCodex(true, undefined, true)
    const { key } = seedExperts()
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await write('Keep this text')
    const trigger = () => form().querySelector<HTMLButtonElement>('[data-testid="phone-create-expert"]')!
    const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="phone-expert-option"]')]
    expect(trigger().textContent).toContain(translateSessionMessage('expert.none'))
    await clickElement(trigger())
    await until('both individuals', () => rows().length === 2)
    expect(rows()[0]!.textContent).toContain('Reviewer')
    await clickElement(rows()[0]!)
    expect(expertChoices.get(key)?.id).toBe('copy-id')
    await clickElement(trigger())
    expect(rows()[0]!.getAttribute('aria-pressed')).toBe('true')
    await typeInto(document.querySelector<HTMLInputElement>('[data-testid="phone-expert-picker"] input')!, 'blog')
    expect(rows()).toHaveLength(1)
    await clickElement(rows()[0]!)
    expect(trigger().textContent).toContain('Writer')
    expect(expertChoices.get(key)?.id).toBe('mine')
    await clickElement(trigger())
    await clickElement(document.querySelector<HTMLButtonElement>('[data-testid="phone-expert-none"]')!)
    expect(expertChoices.get(key)).toBeNull()
    expect(readComposer(input())).toBe('Keep this text')
    expect(rpc.create).not.toHaveBeenCalled()
  })

  it('uses the installed account copy on a compatible computer and clears it on success', async () => {
    prepareCodex(true, undefined, true)
    const key = chooseExpert()
    const onCreated = vi.fn()
    await harness.render(pageOn(remote, { onCreated }))
    await write('Review my work')
    await until('expert ready', () => !send().disabled)
    await act(async () => { send().click() })
    await until('created', () => onCreated.mock.calls.length > 0)
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({ expertId: 'copy-id', prompt: 'Review my work' }), false)
    expect(expertChoices.get(key)).toBeNull()
  })

  it('never drops a chosen expert on an older host unless the user removes it', async () => {
    prepareCodex(true)
    const key = chooseExpert()
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await write('Keep this text')
    await until('host capabilities read', () => rpc.models.mock.calls.length > 0)
    const targets = form().querySelector('[data-testid="phone-task-target-caption"]')!
    const choice = targets.querySelector<HTMLButtonElement>('[data-testid="phone-create-expert"]')!
    expect(choice.textContent).toContain('Reviewer')
    expect(choice.getAttribute('aria-label')).toContain('Reviewer')
    expect(send().disabled).toBe(true)
    await clickElement(targets.querySelector<HTMLButtonElement>('[data-testid="phone-create-expert-clear"]')!)
    await until('ready without the expert', () => !send().disabled)
    expect(expertChoices.get(key)).toBeNull()
    expect(readComposer(input())).toBe('Keep this text')
    expect(rpc.create).not.toHaveBeenCalled()
  })

  it('does not auto-send a plain task if an expert installation fails during folder selection', async () => {
    prepareCodex(true, undefined, true)
    const key = chooseExpert()
    await harness.render(pageOn({ ...remote, device_id: 'bare-computer' }, { onCreated: vi.fn() }))
    await write('Review my work')
    await act(async () => { send().click() })
    await until('folder picker', () => !!document.querySelector('[data-testid="browse-pick-folder"]'))
    // pickExpert clears its own selection when the install fails.
    await act(async () => { expertChoices.set(key, null) })
    await clickElement(document.querySelector<HTMLButtonElement>('[data-testid="browse-pick-folder"]')!)
    await until('ready to send by hand', () => rpc.models.mock.calls.length > 0 && !send().disabled)
    expect(rpc.create).not.toHaveBeenCalled()
    expect(readComposer(input())).toBe('Review my work')
  })

  it('outside a group, a computer with no folder asks before it creates and does not consume the draft', async () => {
    prepareCodex(true)
    await harness.render(pageOn({ ...remote, device_id: 'bare-computer' }, { onCreated: vi.fn() }))
    await write('Find the next failing test')
    expect(send().disabled).toBe(false)
    await act(async () => { send().click() })
    await until('folder menu', () => !!document.querySelector('[data-testid="phone-task-folder-card"]'))
    expect(readComposer(input())).toBe('Find the next failing test')
    expect(rpc.create).not.toHaveBeenCalled()
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="phone-task-folder-card-close"]')!.click() })
    expect(readComposer(input())).toBe('Find the next failing test')
    expect(rpc.create).not.toHaveBeenCalled()
  })

  // The whole path the owner accepted (12-18): no folder yet, type first, send asks for the folder, and the folder picked
  // sends the draft there without a second tap.
  it('outside a group, a computer with no folder: send asks for one, and the folder picked sends the draft there', async () => {
    prepareCodex(true)
    const onCreated = vi.fn()
    await harness.render(pageOn({ ...remote, device_id: 'bare-computer' }, { onCreated }))
    await write('Find the next failing test')
    await act(async () => { send().click() })
    await until('the folder browser', () => !!document.querySelector('[data-testid="browse-pick-folder"]'))
    expect(rpc.create).not.toHaveBeenCalled()
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="browse-pick-folder"]')!.click() })
    await until('created', () => rpc.create.mock.calls.length > 0)
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith('bare-computer', expect.objectContaining({ cwd: '/work/build', prompt: 'Find the next failing test' }), false)
    expect(document.querySelector('[data-testid="phone-task-folder-card"]')).toBeNull()
  })

  // Q-0165: the menu never holds the cloud computer (visibleMachines leaves it out), so a computer that is off is off. One
  // that goes offline while its folders are open is said offline: ❌ a wake, ❌ a 「连接中」 that never ends. Back online,
  // its folders are listed again and the one picked sends the draft there.
  it('a computer that goes offline while its folders are open is said offline, and its folders come back with it', async () => {
    prepareCodex(true)
    const computer: Device = { ...remote, device_id: 'bare-computer' }
    await harness.render(pageOn(computer, { onCreated: vi.fn() }))
    await write('Find the next failing test')
    await act(async () => { send().click() })
    await until('its folders are listed', () => !!document.querySelector('[data-testid="browse-pick-folder"]'))
    await harness.render(pageOn({ ...computer, is_online: false, status: 'offline' }, { onCreated: vi.fn() }))
    await until('said offline', () => !!document.querySelector('[data-testid="phone-task-folder-offline"]'))
    expect(document.querySelector('[data-testid="phone-task-folder-offline"] [data-testid="connection-status"]')?.getAttribute('data-state')).toBe('device_offline')
    expect(document.querySelector('[data-testid="browse-pick-folder"]')).toBeNull()
    await harness.render(pageOn(computer, { onCreated: vi.fn() }))
    await until('its folders are listed again', () => !!document.querySelector('[data-testid="browse-pick-folder"]'))
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="browse-pick-folder"]')!.click() })
    await until('created', () => rpc.create.mock.calls.length > 0)
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith('bare-computer', expect.objectContaining({ cwd: '/work/build', prompt: 'Find the next failing test' }), false)
  })

  // The desktop's rule for a remembered folder that could not be read: said, with a retry; ❌ read as "nothing
  // remembered" and the first folder chosen. Nothing is chosen (no computer is asked) until the retry reads it.
  it('a remembered folder that could not be read is said with a retry, and nothing is chosen until it reads', async () => {
    prepareCodex(true)
    settingsRead.read = async () => { throw new Error('settings down') }
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    const failed = () => form().querySelector<HTMLButtonElement>('[data-testid="place-read-failed"]')
    await until('the failure', () => !!failed())
    expect(failed()!.textContent).toBe('无法读取上次使用的文件夹，请重试。')
    const trigger = form().querySelector<HTMLElement>('[data-testid="phone-task-target-place"]')!
    expect(trigger.textContent).toBe('选择文件夹')
    expect(rpc.options).not.toHaveBeenCalled()
    settingsRead.read = async () => ({})
    await act(async () => { failed()!.click() })
    await until('read again', () => !failed() && trigger.textContent === 'buildThis phone')
    expect(trigger.getAttribute('aria-label')).toBe('This phone · build')
  })

  // The same answer on the phone: with the read failed, a folder picked by hand sends; it does not depend on the memory.
  it('with the remembered folder unread after a failure, a folder picked by hand still sends', async () => {
    prepareCodex(true)
    settingsRead.read = async () => { throw new Error('settings down') }
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await until('the failure', () => !!form().querySelector('[data-testid="place-read-failed"]'))
    await act(async () => { form().querySelector<HTMLButtonElement>('[data-testid="phone-task-target-place"]')!.click() })
    await until('the folder menu', () => !!document.querySelector('[data-testid="phone-task-folder"]'))
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="phone-task-folder"]')!.click() })
    await write('Look at the build')
    await until('send ready', () => !send().disabled)
    await act(async () => { send().click() })
    await until('created', () => rpc.create.mock.calls.length > 0)
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({ cwd: '/work/build', prompt: 'Look at the build' }), false)
  })

  // A place still being read is not guessed (the desktop's rule): the trigger holds the unknown slot and no computer's
  // options are read; once read it names the default folder's computer and folder, and only that computer is asked.
  it('while the place is unread, the trigger holds the unknown slot and no computer stands in for it', async () => {
    prepareCodex(true)
    store.loading = true
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    const trigger = () => form().querySelector<HTMLElement>('[data-testid="phone-task-target-place"]')!
    await until('the trigger', () => !!trigger())
    expect(trigger().querySelector('[data-unknown]')).not.toBeNull()
    expect(input()).not.toBeNull()
    expect(rpc.options).not.toHaveBeenCalled()
    store.loading = false
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await until('the place', () => trigger().textContent === 'buildThis phone')
    expect(trigger().querySelector('[data-unknown]')).toBeNull()
    await until('options read', () => rpc.options.mock.calls.length > 0)
    expect(rpc.options.mock.calls.map(([id]) => id)).toEqual(rpc.options.mock.calls.map(() => remote.device_id))
    // The model is named in words beside the place once its catalogue is read; no loading sentence above it.
    const model = () => form().querySelector<HTMLElement>('[data-testid="phone-task-target-model"]')
    await until('the model', () => !!model() && !model()!.querySelector('[data-unknown]'))
    expect(form().querySelector('[data-testid="phone-task-target-harness"]')?.textContent).toBe('Claude Code')
    expect(model()!.textContent).toBe('默认')
    expect(form().textContent).not.toContain('正在读取该设备的模型列表')
  })

  // owner 12-06: an offline computer is never the default. Its folder is listed but cannot be picked; with no computer that
  // can take work, the page says so above the input, which stays (no other computer stands in for the place).
  it('a folder only on an offline computer: not chosen, dimmed in the menu, and the page says no computer is available', async () => {
    prepareCodex(true)
    await harness.render(pageOn({ ...remote, is_online: false, status: 'offline' }, { onCreated: vi.fn() }))
    await until('the notice', () => document.querySelector('[data-testid="phone-task-folder-missing"]')?.textContent?.includes('没有在线电脑') === true)
    expect(document.querySelector('[data-testid="prompt-editor"]')).not.toBeNull()
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="phone-task-target-place"]')!.click() })
    await until('the folder menu', () => !!document.querySelector('[data-testid="phone-task-folder"]'))
    expect(document.querySelector<HTMLButtonElement>('[data-testid="phone-task-folder"]')!.disabled).toBe(true)
    expect(rpc.options).not.toHaveBeenCalled()
  })

  // owner 12-04: outside a group a task is born with a folder on its computer; the full page draws the folder menu too.
  it('outside a group, the computer\'s folder is chosen and its menu opens on the full page; the task starts there', async () => {
    prepareCodex(true)
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await until('the folder control', () => !!document.querySelector('[data-testid="phone-task-target-place"]'))
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="phone-task-target-place"]')!.click() })
    await until('the folder menu', () => !!document.querySelector('[data-testid="phone-task-folder-card"]'))
    const rows = [...document.querySelectorAll('[data-testid="phone-task-folder"]')].map((row) => row.textContent)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('build')
    expect(document.querySelector('[data-testid="phone-task-folder-none"]')).toBeNull()
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="phone-task-folder"]')!.click() })
    await write('Look at the build')
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({ cwd: '/work/build', prompt: 'Look at the build' }), false)
  })

  it('keeps the draft editable but waits for the existing catalogue before sending an automatic default', async () => {
    prepareCodex()
    const reading = deferred<SessionpageSessionCreateModels>()
    rpc.models.mockReturnValue(reading.promise)
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await write('Do not silently start an unsigned-in default')
    expect(send().disabled).toBe(true)
    expect(input().getAttribute('contenteditable')).toBe('true')
    // The catalogue still being read: the model's words hold the unknown slot, and no sentence says it is loading.
    expect(harness.container.querySelector('[data-testid="phone-task-target-model"] [data-unknown]')).not.toBeNull()
    expect(harness.container.querySelector('[data-testid="agent-watch-create-blocker"]')).toBeNull()
    await act(async () => { send().click() })
    expect(rpc.create).not.toHaveBeenCalled()
    await act(async () => {
      reading.resolve({ harness: 'claude', transport: 'acp', selected: null, selectedEffort: null, harnessState: 'auth-required', harnessReason: null, guguReason: null, models: [{ id: 'platform:available-model', source: 'gugu', name: 'Available model' }], efforts: [] })
      await reading.promise
    })
    expect(readComposer(input())).toBe('Do not silently start an unsigned-in default')
    expect(send().disabled).toBe(false)
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({ model: 'platform:available-model' }), false)
  })

  // The model's words open the sheet while the default is still read, so the engine can be switched; no model can be
  // picked then, so none can be overwritten by the default arriving.
  it('offers no model to pick while the default is still being read, and the engine picked then stays', async () => {
    prepareCodex()
    modelList.real = true
    onTestFinished(() => { modelList.real = false })
    const reading = deferred<SessionpageSessionCreateModels>()
    rpc.models.mockReturnValue(reading.promise)
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    const words = () => form().querySelector<HTMLButtonElement>('[data-testid="phone-task-target-model"]')
    await until('the model words', () => !!words()?.querySelector('[data-unknown]'))
    expect(words()!.disabled).toBe(false)
    await act(async () => { words()!.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="model"]')!.click() })
    expect(document.querySelector('[data-testid="agent-watch-create-models-note"]')).not.toBeNull()
    expect(document.querySelectorAll('[data-testid="agent-watch-create-choice"]')).toHaveLength(0)
    // The words open the sheet on its first page again: the engine is switched there.
    await pickCodex()
    await act(async () => {
      reading.resolve({ harness: 'codex', transport: 'acp', selected: null, selectedEffort: null, harnessState: 'auth-required', harnessReason: null, guguReason: null, models: [{ id: 'platform:available-model', source: 'gugu', name: 'Available model' }], efforts: [] })
      await reading.promise
    })
    await write('Start the one I picked')
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({ harness: 'codex', model: 'platform:available-model' }), false)
  })

  it('sends the shared available default after switching to an unsigned-in Codex', async () => {
    prepareCodex()
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await pickCodex()
    await write('Run with an available model')
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({ harness: 'codex', model: 'platform:available-model' }), false)
  })

  it('gives the first prompt one client id: the create request carries it and the new page draws the first bubble under it (#2296)', async () => {
    prepareCodex()
    const onCreated = vi.fn()
    await harness.render(pageOn(remote, { onCreated }))
    await write('Keep one bubble')
    await act(async () => { send().click() })
    const request = rpc.create.mock.calls[0]![1] as { initialMessageId?: string }
    expect(request.initialMessageId).toMatch(/^[0-9a-f-]{36}$/)
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(remote, expect.objectContaining({ conversationId: 'made' }),
      { id: request.initialMessageId, text: 'Keep one bubble', sentAt: expect.any(Number) }, expect.anything())
  })

  it('creates nothing in a group until the person agrees, and gives the words back when they do not', async () => {
    prepareCodex()
    store.devices = [remote]
    invite.ask.mockResolvedValueOnce(null)
    await harness.render(createNode(CreateSessionPage, { agentCardGroup: { chatId: 'group-1', name: 'Group' }, onBack: vi.fn(), onCreated: vi.fn() }))
    await pickCodex()
    await write('Look at the build')
    await act(async () => { send().click() })
    expect(invite.ask).toHaveBeenCalledExactlyOnceWith('group-1', undefined)
    expect(rpc.create).not.toHaveBeenCalled()
    await until('the words are back', () => !send().disabled)
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledOnce()
    expect(rpc.create.mock.calls[0]?.slice(0, 2)).toEqual([remote.device_id, expect.objectContaining({ chatId: 'group-1', prompt: 'Look at the build' })])
  })

  it('sends the first message to the selected group without a destination hint', async () => {
    prepareCodex()
    store.devices = [remote]
    await harness.render(createNode(CreateSessionPage, { agentCardGroup: { chatId: 'group-1', name: 'Group' }, onBack: vi.fn(), onCreated: vi.fn() }))
    await pickCodex()
    await write('Look at the build')
    expect(form().textContent).not.toContain('它会加入这个群')
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({
      harness: 'codex', chatId: 'group-1', taskChatId: 'group-1', prompt: 'Look at the build', cwd: '/work/build',
    }), false)
  })

  describe('a group task card with files', () => {
    const first = new File(['first bytes'], 'first.txt', { type: 'text/plain' })
    const second = new File(['second bytes'], 'second.txt', { type: 'text/plain' })
    const keyOf = (chatId: string) => mobileCreationDraftKey('create-gate-owner', chatId)
    const chips = () => form().querySelectorAll('[data-slot="composer-attachment"]')
    /** Opens the group's New task page with both files already in its draft, and the words written. */
    async function openWithFiles(chatId: string) {
      composerDrafts.forKey(keyOf(chatId)).setPending([
        { chip: { id: 'first-chip', name: first.name, kind: 'file' }, file: first },
        { chip: { id: 'second-chip', name: second.name, kind: 'file' }, file: second },
      ])
      await harness.render(createNode(CreateSessionPage, { agentCardGroup: { chatId, name: chatId }, onBack: vi.fn(), onCreated: vi.fn() }))
      await pickCodex()
      await write('Look at these files')
      await until('both files are in the composer', () => chips().length === 2)
    }
    /** The second file does not go in the first time it is placed; every other placement does. */
    function failSecondOnce() {
      let fail = true
      rpc.place.mockImplementation(async (file: File) => {
        if (file === second && fail) { fail = false; throw new Error('Upload disconnected') }
        return folderFile(file)
      })
    }
    const placedInto = () => rpc.place.mock.calls.map(([file, to]) => [(file as File).name, (to as { chatId: string }).chatId])
    afterEach(() => {
      composerDrafts.discard(keyOf('group-1'))
      composerDrafts.discard(keyOf('group-2'))
    })

    it('the second file did not go into the chat: the next send places only that one, then makes the card with both', async () => {
      prepareCodex()
      store.devices = [remote]
      failSecondOnce()
      await openWithFiles('group-1')
      await act(async () => { send().click() })
      await until('the failure is said and the files are back', () => !!form().querySelector('[role="alert"]') && chips().length === 2)
      expect(rpc.create).not.toHaveBeenCalled()
      await act(async () => { send().click() })
      await until('the card is made', () => rpc.create.mock.calls.length === 1)
      expect(placedInto()).toEqual([['first.txt', 'group-1'], ['second.txt', 'group-1'], ['second.txt', 'group-1']])
      expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({
        taskChatId: 'group-1', prompt: 'Look at these files\n\n[first.txt](gugu-file://first.txt)\n[second.txt](gugu-file://second.txt)',
      }), false)
    })

    it('the same files sent as a card in another chat go into that chat, each of them', async () => {
      prepareCodex()
      store.devices = [remote]
      failSecondOnce()
      await openWithFiles('group-1')
      await act(async () => { send().click() })
      await until('the failure is said and the files are back', () => !!form().querySelector('[role="alert"]') && chips().length === 2)
      await openWithFiles('group-2')
      await act(async () => { send().click() })
      await until('the card is made', () => rpc.create.mock.calls.length === 1)
      expect(placedInto()).toEqual([
        ['first.txt', 'group-1'], ['second.txt', 'group-1'], ['first.txt', 'group-2'], ['second.txt', 'group-2'],
      ])
      expect(rpc.create).toHaveBeenCalledExactlyOnceWith(remote.device_id, expect.objectContaining({
        taskChatId: 'group-2', prompt: 'Look at these files\n\n[first.txt](gugu-file://first.txt)\n[second.txt](gugu-file://second.txt)',
      }), false)
    })
  })

  it('does not replace an explicitly chosen own default when its catalogue returns', async () => {
    prepareCodex(true, 'platform:gpt-6-luna')
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await pickCodex()
    await pickOwnDefault()
    await write('Keep my explicit selection')
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledOnce()
    expect(rpc.create.mock.calls[0]?.[1]).not.toHaveProperty('model')
  })

  it('shows the existing sign-in explanation when the chosen own model has no login', async () => {
    prepareCodex()
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await pickCodex()
    await pickOwnDefault()
    await write('Keep this draft until sign-in')
    expect(harness.container.querySelector('[data-blocker="model_auth_required"]')?.textContent).toContain('登录')
    expect(send().disabled).toBe(true)
    expect(readComposer(input())).toBe('Keep this draft until sign-in')
    expect(rpc.create).not.toHaveBeenCalled()
  })

  it('sends a model the computer can run although the engine account is signed out, and holds one it cannot', async () => {
    prepareCodex()
    rpc.models.mockImplementation(async (_device: string, harness: string, _view: unknown, model: string | null) => ({
      harness, transport: 'acp', selected: 'free-model', selectedEffort: null, efforts: [],
      harnessState: 'ready', harnessReason: null, guguReason: null,
      selectedCredential: model === 'paid-model' ? 'uncredentialed' : 'credentialed', harnessAuth: 'signed-out',
      models: [{ id: 'free-model', name: 'Free model', source: 'harness' }, { id: 'paid-model', name: 'Paid model', source: 'harness' }],
    }))
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await pickCodex()
    await write('Run on the free model')
    await until('the free model is ready', () => !send().disabled)
    expect(harness.container.querySelector('[data-blocker="model_auth_required"]')).toBeNull()
  })

  it('does not send the own default on another model reading', async () => {
    prepareCodex()
    rpc.options.mockResolvedValue({
      ...options,
      harnesses: [{ ...options.harnesses[0]!, id: 'codex', name: 'Codex' }],
      lastUsed: { projectId: 'phone-project', harness: 'codex', sessionView: 'general', permissionMode: null, model: 'free-model', effort: null },
    })
    const defaultReading = deferred<SessionpageSessionCreateModels>()
    const reading: SessionpageSessionCreateModels = {
      harness: 'codex', transport: 'acp', selected: 'paid-model', selectedEffort: null, efforts: [],
      harnessState: 'ready', harnessReason: null, guguReason: null, selectedCredential: 'credentialed', harnessAuth: 'signed-out',
      models: [{ id: 'free-model', name: 'Free model', source: 'harness' }, { id: 'paid-model', name: 'Paid model', source: 'harness' }],
    }
    rpc.models.mockImplementation(async (_device: string, _harness: string, _view: unknown, model: string | null) =>
      model === null ? defaultReading.promise : reading)
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await write('Run on the default')
    await until('the free model is ready', () => !send().disabled)
    await act(async () => { form().querySelector<HTMLButtonElement>('[data-testid="phone-task-target-model"]')!.click() })
    await pickOwnDefault()
    expect(send().disabled).toBe(true)
    await act(async () => { defaultReading.resolve({ ...reading, selectedCredential: 'uncredentialed' }) })
    await until('the default is held', () => !!harness.container.querySelector('[data-blocker="model_auth_required"]'))
    expect(send().disabled).toBe(true)
  })

  // The verdict is the picked model's own read: another model's never stands in while it is on its way or has failed.
  it.each(['free-model', 'paid-model'])('says nothing of a %s by the model picked before it', async (picked) => {
    prepareCodex()
    const before = picked === 'free-model' ? 'paid-model' : 'free-model'
    rpc.options.mockResolvedValue({
      ...options,
      harnesses: [{ ...options.harnesses[0]!, id: 'claude', name: 'Claude Code' }],
      lastUsed: { projectId: 'phone-project', harness: 'claude', sessionView: 'general', permissionMode: null, model: before, effort: null },
    })
    const reading: SessionpageSessionCreateModels = {
      harness: 'claude', transport: 'acp', selected: 'free-model', selectedEffort: null, efforts: [],
      harnessState: 'ready', harnessReason: null, guguReason: null, selectedCredential: 'credentialed', harnessAuth: 'signed-out',
      models: [{ id: 'free-model', name: 'Free model', source: 'harness' }, { id: 'paid-model', name: 'Paid model', source: 'harness' }],
    }
    const pickedReading = deferred<SessionpageSessionCreateModels>()
    rpc.models.mockImplementation(async (_device: string, _harness: string, _view: unknown, model: string | null) =>
      model === picked ? pickedReading.promise : { ...reading, selectedCredential: (model ?? before) === 'paid-model' ? 'uncredentialed' : 'credentialed' })
    modelList.real = true
    onTestFinished(() => { modelList.real = false })
    const said = () => !!harness.container.querySelector('[data-blocker="model_auth_required"]')
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await write('Run on the picked one')
    await until('the model before is judged', () => said() === (before === 'paid-model') && send().disabled === said())
    await act(async () => { form().querySelector<HTMLButtonElement>('[data-testid="phone-task-target-model"]')!.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="model"]')!.click() })
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[data-testid="agent-watch-create-choice"]')]
      .find((choice) => choice.textContent!.includes(picked === 'free-model' ? 'Free model' : 'Paid model'))!.click() })
    expect(said()).toBe(false)
    expect(send().disabled).toBe(true)
    await act(async () => { pickedReading.reject(new Error('the machine did not answer')) })
    await until('unknown is not held', () => !send().disabled)
    expect(said()).toBe(false)
  })

  // Whether a remembered model is kept is its own read's answer, and what is sent after a fall back is judged by its own.
  it.each([
    { remembered: 'keeps a remembered model that runs when the default needs a sign-in', own: 'credentialed', byDefault: 'uncredentialed', platform: false, sent: 'free-model' },
    { remembered: 'holds the send when neither the remembered model nor the default can run', own: 'uncredentialed', byDefault: 'uncredentialed', platform: false, sent: undefined },
    { remembered: 'falls back to the platform default from a remembered model that needs a sign-in', own: 'uncredentialed', byDefault: 'credentialed', platform: true, sent: 'platform:spare' },
    { remembered: 'falls back to the machine’s own default from a remembered model that needs a sign-in', own: 'uncredentialed', byDefault: 'credentialed', platform: false, sent: null },
  ] as const)('$remembered', async ({ own, byDefault, platform, sent }) => {
    prepareCodex()
    rpc.options.mockResolvedValue({
      ...options,
      harnesses: [{ ...options.harnesses[0]!, id: 'claude', name: 'Claude Code' }],
      lastUsed: { projectId: 'phone-project', harness: 'claude', sessionView: 'general', permissionMode: null, model: 'free-model', effort: null },
    })
    rpc.models.mockImplementation(async (_device: string, _harness: string, _view: unknown, model: string | null) => ({
      harness: 'claude', transport: 'acp', selected: null, selectedEffort: null, efforts: [],
      harnessState: 'ready', harnessReason: null, guguReason: null, harnessAuth: 'signed-out',
      selectedCredential: model === 'free-model' ? own : byDefault,
      models: [{ id: 'free-model', name: 'Free model', source: 'harness' }, ...(platform ? [{ id: 'platform:spare', name: 'Spare', source: 'gugu' }] : [])],
    }))
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await write('Run what was used before')
    const blocked = () => !!harness.container.querySelector('[data-blocker="model_auth_required"]')
    await until('the pick is judged', () => sent === undefined ? blocked() : !send().disabled)
    expect(blocked()).toBe(sent === undefined)
    expect(send().disabled).toBe(sent === undefined)
    if (sent === undefined) return
    await act(async () => { send().click() })
    // The machine's own default goes as no model named.
    expect(rpc.create).toHaveBeenCalledOnce()
    expect((rpc.create.mock.calls[0]![1] as { model?: string }).model).toBe(sent ?? undefined)
  })

  it('asks for a platform model instead of computer sign-in when the native phone has no eligible model', async () => {
    rpc.options.mockResolvedValue(options)
    rpc.models.mockResolvedValue({
      harness: 'pi', transport: 'acp', selected: null, selectedEffort: null, efforts: [],
      harnessState: 'auth-required', harnessReason: null, guguReason: null, selectedCredential: 'uncredentialed',
      models: [{ id: 'platform:members-only', name: 'Members only', source: 'gugu', requires_membership: true }],
    } satisfies SessionpageSessionCreateModels)
    await harness.render(pageOn(device, { onCreated: vi.fn() }))
    await write('留住原稿')
    expect(harness.container.querySelector('[data-testid="agent-watch-create-blocker"]')?.textContent).toBe('请选择可用的咕咕模型')
    expect(send().disabled).toBe(true)
    expect(readComposer(input())).toBe('留住原稿')
    expect(rpc.create).not.toHaveBeenCalled()
  })

  it('retains a signed-in remembered own default even when a factory platform model is offered', async () => {
    prepareCodex(true, 'platform:gpt-6-luna')
    await harness.render(pageOn(remote, { onCreated: vi.fn() }))
    await write('Use the remembered own default')
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledOnce()
    expect(rpc.create.mock.calls[0]?.[1]).not.toHaveProperty('model')
  })

  it('keeps drafts editable while options load and enables a real send only after the host is ready', async () => {
    const reading = deferred<SessionpageSessionCreateOptions>()
    rpc.options.mockReturnValue(reading.promise)
    const onCreated = vi.fn()
    await harness.render(pageOn(device, { onCreated }))
    await write('请检查\n明天的日程')
    expect(input().getAttribute('contenteditable')).toBe('true')
    expect(send().disabled).toBe(true)
    expect(harness.container.querySelector('[data-testid="agent-watch-create-options-loading"]')).toBeTruthy()
    await act(async () => { send().click() })
    expect(rpc.create).not.toHaveBeenCalled()
    expect(readComposer(input())).toBe('请检查\n明天的日程')
    await act(async () => { reading.resolve(options); await reading.promise })
    expect(send().disabled).toBe(false)
    await act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
    expect(rpc.create).not.toHaveBeenCalled()
    await act(async () => { send().click() })
    expect(rpc.create).toHaveBeenCalledExactlyOnceWith(device.device_id, expect.objectContaining({ prompt: '请检查\n明天的日程', projectId: 'phone-project', harness: 'pi' }), true)
    expect(onCreated).toHaveBeenCalledOnce()
  })

  it('retains the same editor and draft through option failure and retry, without sending defaults', async () => {
    using warnings = vi.spyOn(console, 'warn')
    const first = deferred<SessionpageSessionCreateOptions>()
    const retry = deferred<SessionpageSessionCreateOptions>()
    rpc.options.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
    await harness.render(pageOn(device, { onCreated: vi.fn() }))
    const field = input()
    await write('保留我的任务')
    await act(async () => { first.reject(Object.assign(new Error('host request timed out'), { code: 'host_call_timeout' })); await Promise.resolve() })
    expect(input()).toBe(field)
    expect(readComposer(field)).toBe('保留我的任务')
    expect(send().disabled).toBe(true)
    const notice = harness.container.querySelector('[data-testid="agent-watch-create-options-error"]')
    expect(notice?.textContent).toContain('无法读取此机器上的文件夹')
    expect(notice?.textContent).not.toContain('host request timed out')
    expect(warnings).toHaveBeenCalledWith('[phone/create-options] operation failed', { name: 'Error', code: 'host_call_timeout' })
    await act(async () => { (harness.container.querySelector('[data-testid="agent-watch-create-options-retry"]') as HTMLButtonElement).click() })
    expect(rpc.options).toHaveBeenCalledTimes(2)
    expect(input()).toBe(field)
    await write('重试中继续编辑')
    expect(send().disabled).toBe(true)
    expect(rpc.create).not.toHaveBeenCalled()
    await act(async () => { retry.resolve(options); await retry.promise })
    expect(readComposer(field)).toBe('重试中继续编辑')
    expect(send().disabled).toBe(false)
  })

  it('a device whose Gugu is too old is said to need an update, not to have unreadable folders', async () => {
    using _warnings = vi.spyOn(console, 'warn')
    rpc.options.mockRejectedValue(Object.assign(new Error('refused'), { code: 'server_outdated' }))
    await harness.render(pageOn(device, { onCreated: vi.fn() }))
    await act(async () => { await Promise.resolve() })
    const notice = harness.container.querySelector('[data-testid="agent-watch-create-options-error"]')
    expect(notice?.textContent).toContain('该设备上的咕咕版本过旧，请更新后重试。')
    expect(notice?.textContent).not.toContain('无法读取此机器上的文件夹')
  })

  it('options and models read before, a read again that fails is said with a retry; the options stay and the draft still sends', async () => {
    using warnings = vi.spyOn(console, 'warn')
    const { sessionCreateModels, sessionCreateOptions } = await import('../../../apps/desktop/src/lib/agentModelReplicas')
    rpc.options.mockResolvedValue(options)
    await harness.render(pageOn(device, { onCreated: vi.fn() }))
    await write('照旧能发')
    await act(async () => { await Promise.resolve() })
    expect(send().disabled).toBe(false)
    expect(harness.container.querySelector('[data-testid="agent-watch-create-options-error"]')).toBeNull()
    expect(harness.container.querySelector('[data-refresh-failed]')).toBeNull()
    rpc.options.mockRejectedValue(Object.assign(new Error('host request timed out'), { code: 'host_call_timeout' }))
    rpc.models.mockRejectedValue(new Error('catalogue unavailable'))
    await act(async () => {
      await Promise.all([sessionCreateOptions.refresh(device.device_id), sessionCreateModels.refresh(device.device_id)].map((read) => read.catch(() => undefined)))
    })
    const notice = harness.container.querySelector('[data-testid="agent-watch-create-options-error"]')
    expect(notice?.textContent).toContain('无法读取此机器上的文件夹')
    expect(notice?.textContent).not.toContain('host request timed out')
    expect(warnings).toHaveBeenCalledWith('[phone/create-options] operation failed', { name: 'Error', code: 'host_call_timeout' })
    expect(harness.container.querySelector('[data-refresh-failed]')).not.toBeNull()
    await clickElement(harness.container.querySelector<HTMLElement>('[data-testid="phone-task-target-model"]')!)
    expect(document.querySelector<HTMLButtonElement>('[data-testid="agent-watch-create-options-drill"][data-dimension="model"]')?.disabled).toBe(false)
    expect(send().disabled).toBe(false)
  })

  it('blocks a host without a usable harness and an offline phone without disabling or removing the draft', async () => {
    rpc.options.mockResolvedValue({ ...options, harnesses: [{ ...options.harnesses[0]!, status: 'missing' }] })
    const props = { device, onCreated: vi.fn() }
    await harness.render(pageOn(device, props))
    const field = input()
    await write('稍后再发')
    expect(send().disabled).toBe(true)
    expect(harness.container.querySelector('[data-testid="agent-watch-create-blocker"]')?.getAttribute('data-blocker')).toBe('no_usable_harness')
    await act(async () => { send().click() })
    expect(rpc.create).not.toHaveBeenCalled()
    await harness.render(pageOn({ ...device, is_online: false }, props))
    expect(input()).toBe(field)
    expect(readComposer(field)).toBe('稍后再发')
    expect(field.getAttribute('contenteditable')).toBe('true')
    expect(send().disabled).toBe(true)
    expect(harness.container.querySelector('[data-testid="agent-watch-connection-status"]')?.getAttribute('data-state')).toBe('device_offline')
  })
})

it.each(['page', 'group'] as const)('allows a retry from the agent creation %s after the first device read fails', async surface => {
  store.devices = []
  store.error = 'SYNTHETIC_DEVICE_DIAGNOSTIC'
  await harness.render(surface === 'page' ? createNode(CreateSessionPage, { onCreated: vi.fn(), onBack: vi.fn() }) :
    createNode(GroupCreationPage, { onCreated: vi.fn(), group: { chatId: 'group-1', name: 'Fixture group' }, onClose: vi.fn() }))
  const retry = document.querySelector<HTMLElement>('[data-testid="agent-watch-devices-retry"]')
  expect(retry).not.toBeNull()
  expect(document.body.textContent).not.toContain(store.error)
  await clickElement(retry!)
  expect(store.refresh).toHaveBeenCalledOnce()
})

it('keeps the work-directory retry but does not print its raw request failure', async () => {
  store.devices = []
  store.error = 'SYNTHETIC_DIRECTORY_RPC_ERROR'
  await harness.render(createNode(ProjectsPage, { onOpenSession: vi.fn(), scrollMemo: { current: 0 } }))
  const notice = document.querySelector('[data-testid="agent-watch-machines-error"]')
  expect(notice?.textContent).toBeTruthy()
  expect(notice?.textContent).not.toContain(store.error)
  await clickElement(notice!.querySelector('button')!)
  expect(store.refresh).toHaveBeenCalledOnce()
})

it('keeps the dispatched machine picker retry without showing its raw request failure', async () => {
  store.devices = []
  store.error = 'SYNTHETIC_MACHINE_DIRECTORY_DIAGNOSTIC'
  await harness.render(createNode(MachinesPage, { onBack: vi.fn(), onOpenDevice: vi.fn() }))
  const notice = document.querySelector('[data-testid="agent-watch-machines-error"]')
  expect(notice?.textContent).toBeTruthy()
  expect(notice?.textContent).not.toContain(store.error)
  await clickElement(notice!.querySelector('button')!)
  expect(store.refresh).toHaveBeenCalledOnce()
})
