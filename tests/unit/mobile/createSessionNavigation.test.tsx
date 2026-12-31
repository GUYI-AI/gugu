// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { useAui } from '../../../apps/desktop/node_modules/@assistant-ui/react'
import type { Device } from '@gugu/core/shared/types/chat'
import type { SessionpageSessionCreateOptions, SessionpageSessionCreateResult } from '@gugu/session-core/session-record/contract'
import { CreateSessionPage } from '../../../apps/desktop/src/mobile/agent-watch/CreateSessionPage'
import { composerDrafts } from '../../../apps/desktop/src/session/renderer/features/sessions/composer-drafts'
import { mobileCreationDraftKey } from '../../../apps/desktop/src/mobile/agent-watch/create-session-draft'
import { createNode, createReactHarness, deferred } from '../../support/testHarness'
import { freshReplicaAccount } from '../../support/replicaAccount'

type ComposerClient = ReturnType<typeof useAui>['composer']
const state = vi.hoisted(() => ({ owner: 'creation-navigation', composer: null as ComposerClient | null }))
const rpc = vi.hoisted(() => ({ options: vi.fn(), models: vi.fn(), create: vi.fn(), machine: vi.fn() }))
// The page reads the remembered folder from the account's own settings: none here (❌ a read to the network, refused and
// retried, that keeps the place unread for seconds).
// The cloud computer entry beside the folders reads billing; its own test is desktop/cloudComputerTrial.
vi.mock('@/components/cloudComputer/entry', () => ({ useCloudComputerEntry: () => null, openCloudComputerOnPhone: vi.fn() }))
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(), readUserSettingsConfig: async () => ({}) }))
vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', () => ({
  ensureAgentHomeImported: async () => undefined,
}))

vi.mock('../../../apps/desktop/src/store/auth', async (original) => ({
  ...(await original<typeof import('../../../apps/desktop/src/store/auth')>()),
  useAuth: () => ({ user: { id: state.owner } }),
}))
vi.mock('../../../apps/desktop/src/components/session-watch/useMachineLabel', () => ({
  useMachineLabel: () => ({ label: (device: Device) => device.label, isHome: () => false }),
}))
// 新建页从设备目录里挑机器(DESIGN 4a):每一格把要测的那台放进目录。
const retiring = vi.hoisted(() => ({ on: false, offered: true }))
vi.mock('../../../apps/desktop/src/lib/devices/phoneAgentsOffered', async original => ({
  ...await original<object>(), usePhoneAgentsOffered: () => retiring.offered,
  usePhoneAgentRetirement: () => retiring.on ? { endsOn: null, stopped: false } : null,
}))
const store = vi.hoisted(() => ({ devices: [] as import('@gugu/core/shared/types/chat').Device[] }))
vi.mock('../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: store.devices, phones: [] }) }))
// Each computer has a folder available to a standalone task on it.
vi.mock('../../../apps/desktop/src/lib/groups/groupMounts', async original => ({
  ...await original<object>(),
  useAgentCreationMounts: () => ({ state: 'value', value: ['creation-device', 'second-device'].map(deviceId => ({
    chatId: 'task-dm', deviceId, path: '/work/notes', createdAt: '2026-12-04T10:00:00.000Z',
  })) }),
}))
vi.mock('../../../apps/desktop/src/hooks/useWakeCloudComputer', () => ({
  useCloudComputerWake: () => ({ issue: null, dropped: false, retry: vi.fn() }),
}))
vi.mock('../../../apps/desktop/src/components/session-watch/sessionpage-rpc', () => ({
  SessionpageRpcError: class SessionpageRpcError extends Error { readonly code = 'test' },
  fetchCreateOptions: rpc.options,
  fetchCreateModels: rpc.models,
  createSession: rpc.create,
  machineRpc: (...args: unknown[]) => { rpc.machine(...args); return { sessionTimeline: {
    sessionCreateSkills: async () => ({ ok: true, value: { skills: [{ id: '/native/skills/meeting-notes/SKILL.md', name: 'meeting-notes', description: 'Record decisions and next steps' }] } }),
  }, projects: {
    inspectProjectPath: async ({ path }: { path: string }) => ({
      isDirectory: true, existingProject: { id: 'project' }, existingFolderPath: path,
    }),
    listProjectFolders: async () => ({ success: true, data: [{ kind: 'root', path: '/work/notes' }] }),
  } } },
}))
vi.mock('../../../apps/desktop/src/components/assistant-ui/thread.aui', async () => {
  const { useAui } = await import('../../../apps/desktop/node_modules/@assistant-ui/react')
  const { useComposerEditorRef, useComposerPhoneTray } = await import('../../../apps/desktop/src/components/assistant-ui/composer-extras')
  const { PromptEditor } = await import('../../../packages/session-ui/src/react/components/prompt-editor/prompt-editor')
  return { ThreadComposer: () => {
    state.composer = useAui().composer
    const ref = useComposerEditorRef()
    const tray = useComposerPhoneTray()
    return <>{createElement(PromptEditor, { ref, onChange: text => state.composer!.setText(text) })}{tray?.controls}</>
  } }
})

const options: SessionpageSessionCreateOptions = {
  projects: [{ id: 'project', name: 'Project', path: '/project' }],
  harnesses: [{ id: 'codex', name: 'Codex', status: 'available', watchable: true, sessionViews: ['general'], permissionModes: ['read-only'] }],
  lastUsed: null,
}
const device: Device = {
  device_id: 'creation-device', label: 'Mac', hostname: 'mac', platform: 'darwin', status: 'online',
  is_online: true, last_seen_at: '2026-10-21T00:00:00.000Z', capabilities: { terminals: [], runtimes: ['codex'] },
}
const row = { conversationId: 'created-task', projectId: 'project', title: 'Created task' }
const result: SessionpageSessionCreateResult = { ...row, session: { ...row, harness: 'codex', runtime: 'acp', agentStatus: null, lastInteractedAt: null, supported: true } }
let harness: ReturnType<typeof createReactHarness>
const pageOn = (on: Device, props: Omit<Parameters<typeof CreateSessionPage>[0], 'onBack'> & { onBack?: () => void }) => {
  store.devices = [on]
  return createNode(CreateSessionPage, props)
}
beforeEach(async () => {
  await freshReplicaAccount(state.owner)

  harness = createReactHarness()
  state.composer = null
  state.owner = 'creation-navigation'
  composerDrafts.set(mobileCreationDraftKey(state.owner), '')
  rpc.options.mockReset().mockResolvedValue(options)
  rpc.models.mockReset().mockResolvedValue({ harness: 'codex', models: [], efforts: [], selected: null, selectedEffort: null })
  rpc.create.mockReset()
  rpc.machine.mockReset()
})
afterEach(() => { harness.cleanup() })

async function sendFirst() {
  // The place is read first (the memory, the mounts): until then nothing is chosen and a send has no machine to go to.
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(harness.container.querySelector('[data-testid="phone-task-target-place"] [data-unknown]')).toBeNull()
  })
  await act(async () => { state.composer!.setText('原来的任务'); state.composer!.send() })
  expect(rpc.create).toHaveBeenCalledTimes(1)
}

describe('creation keeps its navigation and draft ownership', () => {
  it('settles a late successful creation without reopening a page the user left', async () => {
    const pending = deferred<SessionpageSessionCreateResult>()
    rpc.create.mockReturnValue(pending.promise)
    const onCreated = vi.fn()
    await harness.render(pageOn(device, { onBack: vi.fn(), onCreated }))
    await sendFirst()
    await harness.render(null)
    await act(async () => { pending.resolve(result); await pending.promise })
    expect(onCreated).not.toHaveBeenCalled()
    expect(composerDrafts.get(mobileCreationDraftKey(state.owner))).toBe('')
  })

  it('does not replace newer typing when the first creation fails', async () => {
    const pending = deferred<SessionpageSessionCreateResult>()
    rpc.create.mockReturnValue(pending.promise)
    await harness.render(pageOn(device, { onBack: vi.fn(), onCreated: vi.fn() }))
    await sendFirst()
    await act(async () => { state.composer!.setText('正在写下一句'); pending.reject(new Error('network unavailable')); await Promise.resolve() })
    expect(state.composer!.getState().text).toBe('正在写下一句')
    expect(harness.container.querySelector('[data-testid="agent-watch-create-error"]')).not.toBeNull()
  })

  it('does not offer or read an online phone whose host has stopped: it is not a machine to run on', async () => {
    const stoppedPhone = { ...device, platform: 'android', capabilities: { host_kind: 'phone', host_runtime_capability: 0, terminals: [], runtimes: [] } } as Device
    await harness.render(pageOn(stoppedPhone, { onBack: vi.fn(), onCreated: vi.fn() }))
    expect(rpc.options).not.toHaveBeenCalled()
    expect(harness.container.querySelector('[data-testid="phone-task-target-model"]')).toBeNull()
    expect(document.querySelector('[data-dimension="machine"][data-option-id]')).toBeNull()
  })

  // owner 12-06: an offline computer is never the default, and a new Agent's row has no skills (the desktop's has none).
  it('an offline computer is not chosen: nothing is read from it and the row offers no skills', async () => {
    await harness.render(pageOn({ ...device, is_online: false, status: 'offline' }, { onCreated: vi.fn() }))
    expect(harness.container.querySelector('[data-testid="agent-watch-create-skills"]')).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(harness.container.querySelector('[data-testid="phone-task-target-place"]')?.getAttribute('aria-label')).toBe('选择文件夹')
    // The input stays (as on the desktop): no other computer stands in, a send asks for the folder.
    expect(harness.container.querySelector('[data-testid="prompt-editor"]')).not.toBeNull()
    expect(rpc.machine).not.toHaveBeenCalled()
    expect(rpc.options).not.toHaveBeenCalled()
  })

  it('keeps the composing draft while replacing device catalogs, without exposing or submitting old options', async () => {
    const next = deferred<SessionpageSessionCreateOptions>()
    rpc.options.mockImplementation((id: string) => id === 'second-device' ? next.promise : Promise.resolve(options))
    store.devices = [device, { ...device, device_id: 'second-device', label: 'Second Mac' }]
    await harness.render(createNode(CreateSessionPage, { onCreated: vi.fn() }))
    const composer = state.composer!
    // Another computer is another folder: picked in the folder menu, where each folder names its computer.
    await act(async () => { composer.setText('正在输入的草稿'); harness.container.querySelector<HTMLButtonElement>('[data-testid="phone-task-target-place"]')!.click() })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="phone-task-folder"][data-option-id^="second-device"]')!.click() })
    await act(async () => { harness.container.querySelector<HTMLButtonElement>('[data-testid="phone-task-target-model"]')!.click() })
    expect(state.composer).toBe(composer)
    expect(composer.getState().text).toBe('正在输入的草稿')
    expect(document.querySelector<HTMLButtonElement>('[data-dimension="harness"][data-testid="agent-watch-create-options-drill"]')!.disabled).toBe(true)
    expect(harness.container.querySelector('[data-testid="agent-watch-create-options-loading"]')).not.toBeNull()
    expect(rpc.models).not.toHaveBeenCalledWith('second-device', expect.anything(), expect.anything(), expect.anything(), expect.anything())
    await act(async () => { composer.send() })
    expect(rpc.create).not.toHaveBeenCalled()
    await act(async () => { next.resolve(options); await next.promise })
    expect(rpc.models).toHaveBeenLastCalledWith('second-device', 'codex', null, null, false)
    expect(composer.getState().text).toBe('正在输入的草稿')
  })
})

// A phone that runs agents is listed with the machines, not apart: leaving `phones` out is not enough.
it('offers no phone as a place for a new agent once phone agents are retiring', async () => {
  retiring.on = true
  const phone: Device = { ...device, device_id: 'host-phone', label: 'Pocket', platform: 'ios',
    capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } }
  await harness.render(pageOn(phone, { onCreated: vi.fn() }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(harness.container.textContent).not.toContain('Pocket')
  expect(harness.container.querySelector('[data-testid="phone-task-folder-missing"]')).not.toBeNull()
  retiring.on = false
})

// Naming no retirement changes nothing: a host phone stays where it was listed, official models or not.
it('keeps a phone that runs agents among the places while nothing retires it', async () => {
  retiring.offered = false
  const phone: Device = { ...device, device_id: 'host-phone', label: 'Pocket', platform: 'ios',
    capabilities: { terminals: [], runtimes: ['pi'], host_kind: 'phone', host_runtime_capability: 1 } }
  await harness.render(pageOn(phone, { onCreated: vi.fn() }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(harness.container.textContent).toContain('Pocket')
  retiring.offered = true
})
