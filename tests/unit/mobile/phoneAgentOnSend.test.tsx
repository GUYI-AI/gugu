// @vitest-environment jsdom
// New Agent on a phone whose own agents are off: chosen, the send turns them on and goes once the phone is ready.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Device } from '@gugu/core/shared/types/chat'
import { clickElement, createNode, createReactHarness } from '../../support/testHarness'
import { until } from '../../support/awaitCondition'
import { writeComposer } from '../../support/composerEditor'
import { freshReplicaAccount } from '../../support/replicaAccount'

const OWNER = 'phone-send-owner', PHONE = `phone-install-${OWNER}`, SETTINGS = `gugu.phoneDevice.v1:${OWNER}`
const io = vi.hoisted(() => ({ create: vi.fn(), enable: vi.fn(), restart: vi.fn(), modal: vi.fn(), host: true,
  edit: null as null | ((file: File, caption: string) => unknown),
  phone: { link: { state: 'off' }, host: null } as Record<string, unknown>, store: { devices: [] as import('@gugu/core/shared/types/chat').Device[] } }))
// The cloud computer entry beside the folders reads billing; its own test is desktop/cloudComputerTrial.
vi.mock('@/components/cloudComputer/entry', () => ({ useCloudComputerEntry: () => null, openCloudComputerOnPhone: vi.fn() }))
vi.mock('@gugu/core/cloud/userSettings', async original => ({ ...await original<object>(), readUserSettingsConfig: async () => ({}) }))
vi.mock('../../../apps/desktop/src/store/auth', async original => ({ ...await original<object>(), useAuth: () => ({ user: { id: 'phone-send-owner' } }) }))
vi.mock('../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: io.store.devices, phones: [], loading: false, error: null }) }))
vi.mock('../../../apps/desktop/src/platform', async () => {
  const { platform } = await import('../../support/capacitorPlatformTestDouble')
  return { platform: { ...platform, capabilities: { ...platform.capabilities, get phoneAgentHost() { return io.host } } } }
})
vi.mock('../../../apps/desktop/src/mobile/local-agent/usePhoneHostIdentity', () => ({ usePhoneHostIdentity: () => ({ ios: false, binding: null, deviceId: io.host ? 'phone-install-phone-send-owner' : null, publication: { status: 'waiting' } }) }))
vi.mock('../../../apps/desktop/src/mobile/phone-device/phoneDeviceRuntime', () => ({ enablePhoneAgentHost: io.enable, restartPhoneAgentHost: io.restart, usePhoneDevice: () => io.phone }))
vi.mock('../../../apps/desktop/src/mobile/ios-host/iosHostRuntime', () => ({ iosHostRuntime: {}, useIOSHostRuntimeSnapshot: () => ({ phase: 'inactive', host: null }) }))
vi.mock('../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => true, readMobileShell: () => true }))
vi.mock('../../../apps/desktop/src/lib/imageViewer', async original => ({ ...await original<object>(),
  openComposerImage: (_attachment: unknown, _cell: unknown, edit: typeof io.edit) => { io.edit = edit; return true } }))
vi.mock('@renderer/lib/modal/modal-provider', async original => ({ ...await original<object>(), showModal: io.modal }))
vi.mock('../../../apps/desktop/src/hooks/useWakeCloudComputer', () => ({ useCloudComputerWake: () => ({ issue: null, dropped: false, retry: vi.fn() }) }))
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => {
  const options = async () => ({ projects: [{ id: 'phone-project', name: 'Phone', path: '/p' }], lastUsed: null,
    harnesses: [{ id: 'pi', name: 'Pi', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: ['read-only'] }] })
  const models = async () => ({ harness: 'pi', models: [], efforts: [], selected: null, selectedEffort: null })
  return { SessionpageRpcError: class extends Error { readonly code = 'test' }, fetchCreateOptions: options,
    fetchCreateModels: models, createSession: io.create, machineRpc: () => ({}) }
})

const { CreateSessionPage } = await import('../../../apps/desktop/src/mobile/agent-watch/CreateSessionPage')
const { composerDrafts } = await import('@renderer/features/sessions/composer-drafts')
const { mobileCreationDraftKey } = await import('../../../apps/desktop/src/mobile/agent-watch/create-session-draft')
const { setPhoneAgentHostEnabled } = await import('../../../apps/desktop/src/mobile/phone-device/phoneDeviceSettings')
const { setLocalePreference } = await import('../../../apps/desktop/src/i18n')
const { translateSessionMessage } = await import('@renderer/localization/locale-store')
const { myMounts } = await import('../../../apps/desktop/src/lib/groups/groupMounts')

const KEY = mobileCreationDraftKey(OWNER)
const ready: Device = { device_id: PHONE, label: 'Pixel', hostname: 'phone', platform: 'android', status: 'online', is_online: true, last_seen_at: '2026-12-25T00:00:00Z',
  capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } }
let h: ReturnType<typeof createReactHarness>
const made = vi.fn()
const draw = () => h.render(createNode(CreateSessionPage, { onCreated: made }))
const part = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const send = () => h.container.querySelector<HTMLButtonElement>(`button[aria-label="${translateSessionMessage('composer.sendMessage')}"]`)!
/** As a first-screen card leaves it. */
const card = () => {
  const draft = composerDrafts.forKey(KEY)
  draft.setHandoff({ sendWhenReady: false, words: '做一个主页' })
  draft.setPrompt('做一个主页')
  draft.setFolderSelection({ deviceId: PHONE, folder: null })
}
const phoneReady = async () => { io.store.devices = [ready]; await draw() }

beforeEach(async () => {
  localStorage.clear(); setLocalePreference('zh-CN')
  await freshReplicaAccount(OWNER)
  myMounts.set([], [])
  io.host = true; io.store.devices = []; io.phone = { link: { state: 'off' }, host: null }
  made.mockReset(); io.modal.mockReset(); io.restart.mockReset()
  io.enable.mockReset().mockImplementation(async (owner: string) => setPhoneAgentHostEnabled(owner, true))
  io.create.mockReset().mockResolvedValue({ conversationId: 'made', projectId: 'phone-project', title: 'T', session: { conversationId: 'made', supported: true } })
  h = createReactHarness()
})
afterEach(() => { h.cleanup(); composerDrafts.discard(KEY); setPhoneAgentHostEnabled(OWNER, false) })

it('a card, then send: turned on once, sent once, with nothing more to press', async () => {
  card(); await draw()
  await until('the send', () => !!send() && !send().disabled)
  expect(part('phone-task-target-place')!.textContent).toBe('这台手机')
  expect(io.enable).not.toHaveBeenCalled()
  await clickElement(send())
  await until('starting', () => part('phone-agent-starting')?.textContent === '正在启动手机智能体')
  expect(io.create).not.toHaveBeenCalled()
  await phoneReady()
  await until('sent', () => made.mock.calls.length === 1)
  expect([io.enable.mock.calls.length, io.create.mock.calls.length]).toEqual([1, 1])
  expect(io.create.mock.calls[0]).toMatchObject([PHONE, { prompt: '做一个主页' }, true])
  expect(io.modal).not.toHaveBeenCalled()
})

it('turned off by the person: asked first; no leaves it off, the words in the box and nothing sent', async () => {
  setPhoneAgentHostEnabled(OWNER, false)
  const saved = localStorage.getItem(SETTINGS)
  let no = () => {}
  io.modal.mockImplementation((_id: string, args: { onClose: () => void }) => { no = args.onClose })
  card(); await draw()
  await until('the send', () => !!send() && !send().disabled)
  await clickElement(send())
  expect(io.modal.mock.calls[0]![1]).toMatchObject({ title: '打开手机智能体？', confirmLabel: '打开' })
  expect(part('phone-agent-starting')).toBeNull()
  await act(async () => { no() })
  expect(io.enable).not.toHaveBeenCalled()
  expect(localStorage.getItem(SETTINGS)).toBe(saved)
  await phoneReady()
  await until('ready', () => !send().disabled)
  expect(io.create).not.toHaveBeenCalled()
  expect(composerDrafts.get(KEY)).toBe('做一个主页')
})

it('turned off by the person: yes turns it on and sends', async () => {
  setPhoneAgentHostEnabled(OWNER, false)
  io.modal.mockImplementation((_id: string, args: { onSuccess: () => void }) => args.onSuccess())
  card(); await draw()
  await until('the send', () => !!send() && !send().disabled)
  await clickElement(send())
  await until('turned on', () => io.enable.mock.calls.length === 1)
  await phoneReady()
  await until('sent', () => made.mock.calls.length === 1)
})

it('words changed while the phone starts are not sent by themselves', async () => {
  card(); await draw()
  await until('the send', () => !!send() && !send().disabled)
  await clickElement(send())
  await until('starting', () => !!part('phone-agent-starting'))
  await act(async () => { writeComposer(part('prompt-editor')!, '做一个主页，深色的') })
  await phoneReady()
  await until('ready', () => !send().disabled)
  expect(io.create).not.toHaveBeenCalled()
  await clickElement(send())
  await until('sent', () => made.mock.calls.length === 1)
})

it('a picture edited while the phone starts is not sent by itself', async () => {
  card()
  composerDrafts.forKey(KEY).setPending([{ chip: { id: 'shot', name: 'shot.png', kind: 'image' }, file: new File(['before'], 'shot.png', { type: 'image/png' }) }])
  await draw()
  await until('the send', () => !!send() && !send().disabled && !!h.container.querySelector('[data-slot="composer-attachment"]'))
  await clickElement(send())
  await until('starting', () => !!part('phone-agent-starting'))
  await clickElement(h.container.querySelector<HTMLElement>('[data-slot="composer-attachment"]')!)
  await act(async () => { await io.edit!(new File(['after'], 'shot.png', { type: 'image/png' }), '') })
  await phoneReady()
  await until('ready', () => !send().disabled)
  expect(io.create).not.toHaveBeenCalled()
})

it.each([
  ['could not be reached', { link: { state: 'error' }, host: null }],
  ['interrupted part-way', { link: { state: 'connecting' }, host: { ownerId: OWNER, status: 'interrupted', ready: false } }],
  ['stopped', { link: { state: 'connecting' }, host: { ownerId: OWNER, status: 'stopped', ready: false } }],
])('it does not start (%s): said, and another send starts it again', async (_how, phone) => {
  card(); await draw()
  await until('the send', () => !!send() && !send().disabled)
  await clickElement(send())
  await until('starting', () => part('phone-agent-starting')?.textContent === '正在启动手机智能体')
  io.phone = phone; await draw()
  await until('the failure', () => part('phone-agent-starting')?.textContent === '手机智能体启动失败')
  await clickElement(send())
  expect(io.restart).toHaveBeenCalledTimes(1)
  expect(io.create).not.toHaveBeenCalled()
  io.phone = { link: { state: 'connecting' }, host: null }; await draw()
  await phoneReady()
  await until('sent', () => made.mock.calls.length === 1)
  expect(io.create).toHaveBeenCalledTimes(1)
})

it('said to have failed, then the phone comes up without a press: not sent by itself, the next press sends', async () => {
  card(); await draw()
  await until('the send', () => !!send() && !send().disabled)
  await clickElement(send())
  await until('starting', () => !!part('phone-agent-starting'))
  io.phone = { link: { state: 'error' }, host: null }; await draw()
  await until('the failure', () => part('phone-agent-starting')?.textContent === '手机智能体启动失败')
  io.phone = { link: { state: 'online' }, host: { ownerId: OWNER, status: 'ready', ready: true } }
  await phoneReady()
  await until('ready', () => !send().disabled)
  expect(io.create).not.toHaveBeenCalled()
  expect(composerDrafts.get(KEY)).toBe('做一个主页')
  await clickElement(send())
  await until('sent', () => made.mock.calls.length === 1)
})

it('left while the phone starts, and back once it is ready: not sent by itself', async () => {
  card(); await draw()
  await until('the send', () => !!send() && !send().disabled)
  await clickElement(send())
  await until('starting', () => !!part('phone-agent-starting'))
  await h.render(createNode('div'))
  await phoneReady()
  await until('ready', () => !!send() && !send().disabled)
  expect(io.create).not.toHaveBeenCalled()
  expect(composerDrafts.get(KEY)).toBe('做一个主页')
})

it('no card: this phone is not chosen for the person; the send asks, and picking it there turns it on', async () => {
  composerDrafts.set(KEY, '我自己的事'); await draw()
  await until('the send', () => !!send() && !send().disabled)
  expect(part('phone-task-target-place')!.textContent).not.toContain('这台手机')
  await clickElement(send())
  await until('the places', () => !!part('phone-task-folder-phone'))
  expect(io.enable).not.toHaveBeenCalled()
  await clickElement(part('phone-task-folder-phone')!)
  await until('turned on', () => io.enable.mock.calls.length === 1)
  await phoneReady()
  await until('sent', () => made.mock.calls.length === 1)
})

it('nowhere to start (the web, no computer): said, and a send opens no empty menu', async () => {
  io.host = false
  composerDrafts.set(KEY, '我自己的事'); await draw()
  await until('the notice', () => part('phone-task-folder-missing')?.textContent === '没有在线电脑。在电脑上打开咕咕并登录同一账号，就能在这里新建。')
  expect(send().disabled).toBe(true)
})
