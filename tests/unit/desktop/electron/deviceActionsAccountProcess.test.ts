/**
 * Accounts in their own processes: an Agent in the account process uses this computer (clipboard, notifications, links,
 * the screen) through the window, with the grants the person gave there. Both ends are the real ones, over a real socket.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVICE_ACTION_RESULT_EVENT, DEVICE_ACTION_RPC_TYPE, type DeviceActionResult, type DeviceActionsCapability } from '@gugu/core/shared/deviceActions'
import type { DeviceRpcHandlerContext } from '@gugu/core/cloud/deviceRpcResponder'
import { createAccountDeviceActionsRuntime, createDeviceActionsRuntime, type DeviceActionsRuntime, type WindowDeviceActionsRuntime } from '../../../../apps/desktop/electron/device-actions/runtime'
import { createClipboardFamily } from '../../../../apps/desktop/electron/device-actions/families/clipboard'
import { createPerfFamily } from '../../../../apps/desktop/electron/device-actions/families/perf'
import { createWindowActions, type DeviceActionAsk } from '../../../../apps/desktop/electron/device-actions/window-actions'
import type { ActionFamily, FamilyContext, Outcome } from '../../../../apps/desktop/electron/device-actions/catalog'
import { callWindow, onWindowAttached } from '../../../../apps/desktop/electron/foundation/server/window-calls'
import { ACCOUNT, accountProcess, DEVICE, TIMEOUT, windowOf } from './accountWindowRig'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'

installHostLocaleStore(new HostLocaleStore(() => ['zh-CN']))

const log = { info: vi.fn(), warn: vi.fn() }
let home: string
let clipboard: string
let shown: boolean
let slow: { ctx: FamilyContext; finish(outcome: Outcome): void } | null
let window: WindowDeviceActionsRuntime
let account: DeviceActionsRuntime
let events: Array<{ type: string; result?: DeviceActionResult }>
const changed = vi.fn()
/** The window heard that the link to this account is gone. */
const gone = vi.fn()

/** An action that takes as long as the test says, and asks the system on connecting. */
const slowFamily = (probe: () => Promise<Outcome>): ActionFamily => ({
  groups: [{ id: 'slow', platforms: ['linux'], probe }],
  actions: [{
    name: 'slow.do', group: 'slow', title: '慢', titleEn: 'Slow', description: 'Slow', risk: 'low', confirm: 'never', input_schema: { type: 'object' },
    run: (_args: unknown, ctx: FamilyContext) => new Promise<Outcome>((finish) => { slow = { ctx, finish } }),
  }],
}) as unknown as ActionFamily
let probe: () => Promise<Outcome>

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gugu-account-actions-'))
  clipboard = 'copied by the person'; shown = true; slow = null; events = []
  probe = async () => ({ ok: true, data: null })
  changed.mockClear(); gone.mockClear(); log.warn.mockClear()
  window = createDeviceActionsRuntime({
    userData: home, deviceId: async () => DEVICE, platform: 'linux', serverMode: false, isPackaged: false, nativeDir: null,
    families: [createClipboardFamily(), createPerfFamily(), slowFamily(() => probe())],
    deps: {
      clipboardRead: async () => clipboard, clipboardWrite: async (text: string) => { clipboard = text }, clipboardReadImage: async () => null,
      perf: { snapshot: () => ({ cpu: 1 }), history: vi.fn(), capture: vi.fn() },
    } as unknown as Parameters<typeof createDeviceActionsRuntime>[0]['deps'],
    openSystemSettings: async () => undefined, log,
  })
  account = createAccountDeviceActionsRuntime({
    deviceId: async () => DEVICE, call: (question) => callWindow('deviceActions', question), onAttached: onWindowAttached, nativeDir: null, isPackaged: false, log,
  })
  account.onCapabilityChanged(changed)
  account.setLocalEventSink((event) => events.push(event as (typeof events)[number]))
})
afterEach(() => {
  account.dispose(); window.dispose()
  rmSync(home, { recursive: true, force: true })
})

async function attach() {
  const { socketPath, dropLinks } = await accountProcess()
  const { links } = windowOf(socketPath, (_method, params, of) => window.accounts.answer(params as DeviceActionAsk, of), () => shown, undefined, (of) => { window.accounts.accountGone(of); gone(of) })
  expect(await links.open(DEVICE)).toEqual({ ok: true })
  await vi.waitFor(() => expect(changed).toHaveBeenCalled())
  return { dropLinks }
}
let calls = 0
const request = (action: string, args: Record<string, unknown> = {}, timeout_ms = 30_000) => ({ v: 1, call_id: `c-${++calls}`, action, args, timeout_ms, deadline_at: new Date(Date.now() + 60_000).toISOString(), caller: { name: 'Kip' } })
/** As the caller sees it: refused at once, or the result that comes after 「收到」. */
async function use(action: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<DeviceActionResult> {
  const call = request(action, args, timeoutMs)
  const { result } = await account.callLocal(DEVICE_ACTION_RPC_TYPE, call) as { result: DeviceActionResult & { state?: string } }
  if (result.state !== 'accepted') return result
  return vi.waitFor(() => {
    const done = events.find((event) => event.type === DEVICE_ACTION_RESULT_EVENT && event.result?.call_id === call.call_id)?.result
    if (!done) throw new Error('no result yet')
    return done
  }, { timeout: TIMEOUT, interval: 5 })
}
const entry = (name: string) => (account.capability() as DeviceActionsCapability).actions.find((action) => action.name === name)
const available = (name: string) => entry(name)?.available

describe('an account process uses the computer through the window', () => {
  it('reads and writes the window\'s clipboard once the group is connected, and says why not before', async () => {
    await attach()
    expect(available('clipboard.read')).toBe(false)
    expect(await use('clipboard.read')).toMatchObject({ ok: false, code: 'not_granted', message: expect.stringContaining('Connect') })
    expect(await account.ungrantedGroup('clipboard.read')).toEqual({ group: 'clipboard', groupTitle: { 'zh-CN': expect.any(String), 'en-US': expect.any(String) } })
    expect(await account.connect('clipboard')).toEqual({ ok: true })
    expect(await account.ungrantedGroup('clipboard.read')).toBeNull()
    expect(await use('clipboard.read')).toMatchObject({ ok: true, data: { text: 'copied by the person' } })
    expect(await use('clipboard.write', { text: 'by the Agent' })).toMatchObject({ ok: true })
    expect(clipboard).toBe('by the Agent')
    // One set of grants: the window's file.
    expect(JSON.parse(readFileSync(join(home, 'device-action-grants.json'), 'utf8'))).toMatchObject({ groups: { clipboard: true } })
  }, TIMEOUT)

  it('has the device row say so as soon as the person changes a grant in the window', async () => {
    await attach()
    changed.mockClear()
    await window.connect('clipboard')
    await vi.waitFor(() => expect(available('clipboard.read')).toBe(true))
    expect(changed).toHaveBeenCalledTimes(1)
  }, TIMEOUT)

  it('has the device row say it when the system refuses a group', async () => {
    await window.connect('slow')
    await attach()
    expect(available('slow.do')).toBe(true)
    const asked = use('slow.do')
    await vi.waitFor(() => expect(slow).not.toBeNull())
    slow!.finish({ ok: false, code: 'os_permission', message: 'Screen Recording is off' })
    expect(await asked).toMatchObject({ ok: false, code: 'os_permission' })
    await vi.waitFor(() => expect(entry('slow.do')).toMatchObject({ available: false, unavailable_reason: 'os_permission' }))
  }, TIMEOUT)

  it('shows its calls among the window\'s recent ones while the window shows that account', async () => {
    window.accounts.shown(ACCOUNT)
    await attach()
    await use('clipboard.read')
    const handle = vi.fn()
    window.registerIpc({ handle } as never, () => [])
    const state = handle.mock.calls.find(([channel]) => channel === 'device-actions:state')![1] as () => Promise<{ recent: unknown[] }>
    await vi.waitFor(async () => expect((await state()).recent).toEqual([expect.objectContaining({ action: 'clipboard.read', callerName: 'Kip', ok: false, code: 'not_granted' })]))
    // Its process going down and coming back is no other account.
    window.accounts.shown(ACCOUNT)
    expect((await state()).recent).toHaveLength(1)
    window.accounts.shown('account-b')
    expect((await state()).recent).toEqual([])
  }, TIMEOUT)

  it('answers another computer of the account only what may cross, and publishes the result to it', async () => {
    await attach()
    await window.connect('perf'); await window.connect('clipboard')
    const publishEvent = vi.fn()
    const remote = { request: { type: DEVICE_ACTION_RPC_TYPE, request_id: 'r', user_id: 'u', payload: null }, env: {}, publishEvent } as unknown as DeviceRpcHandlerContext
    const handle = account.rpcHandlers()[DEVICE_ACTION_RPC_TYPE]
    expect(await handle(request('clipboard.read'), remote)).toMatchObject({ error: { code: 'device_scope_mismatch' } })
    expect(await handle(request('perf.snapshot'), remote)).toMatchObject({ result: { state: 'accepted' } })
    await vi.waitFor(() => expect(publishEvent).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ ok: true, data: { cpu: 1 } }) })))
  }, TIMEOUT)
})

describe('an action still running and a window that does not answer are not the same', () => {
  it('waits for a slow action and for a person far longer than for an answer', async () => {
    const quick = createAccountDeviceActionsRuntime({
      deviceId: async () => DEVICE, call: (question) => callWindow('deviceActions', question), onAttached: onWindowAttached, nativeDir: null, isPackaged: false, log, answerMs: 40,
    })
    quick.setLocalEventSink((event) => events.push(event as (typeof events)[number]))
    await attach()
    const person = Promise.withResolvers<Outcome>()
    probe = () => person.promise
    const connecting = quick.connect('slow')
    await new Promise((resolve) => setTimeout(resolve, 120))
    person.resolve({ ok: true, data: null })
    expect(await connecting).toEqual({ ok: true })
    const call = request('slow.do')
    expect(await quick.callLocal(DEVICE_ACTION_RPC_TYPE, call)).toMatchObject({ result: { state: 'accepted' } })
    await vi.waitFor(() => expect(slow).not.toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 120))
    slow!.finish({ ok: true, data: 'done' })
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ result: { ok: true, data: 'done' } }))
    quick.dispose()
  }, TIMEOUT)

  it('passes on what the action says while it runs, and tells no other account', async () => {
    await window.connect('slow')
    await attach()
    const actions = createWindowActions({ call: (question) => callWindow('deviceActions', question), onAttached: onWindowAttached, log })
    const note = vi.fn()
    const running = actions.provider.run('slow.do', {}, { callId: 'c', signal: new AbortController().signal, note })
    await vi.waitFor(() => expect(slow).not.toBeNull())
    slow!.ctx.note('halfway')
    await vi.waitFor(() => expect(note).toHaveBeenCalledWith('halfway'))
    slow!.finish({ ok: true, data: 1 })
    expect(await running).toEqual({ ok: true, data: 1 })
    actions.dispose()

    slow = null
    await window.accounts.answer({ op: 'run', run: 'r-1', action: 'slow.do', args: {}, callId: 'c' }, ACCOUNT)
    await vi.waitFor(() => expect(slow).not.toBeNull())
    await expect(window.accounts.answer({ op: 'next', run: 'r-1' }, 'account-b')).rejects.toThrow('No such device action')
    await window.accounts.answer({ op: 'cancel', run: 'r-1' }, 'account-b')
    expect(slow!.ctx.signal.aborted).toBe(false)
    await expect((async () => await window.accounts.answer({ op: 'other' } as never, ACCOUNT))()).rejects.toThrow('unknown device action question')
    slow!.finish({ ok: true, data: 2 })
    await expect(window.accounts.answer({ op: 'next', run: 'r-1' }, ACCOUNT)).resolves.toEqual({ outcome: { ok: true, data: 2 } })
  }, TIMEOUT)

  it('a call that runs out of its own time stops the action in the window', async () => {
    await window.connect('slow')
    await attach()
    const asked = use('slow.do', {}, 1_000)
    await vi.waitFor(() => expect(slow).not.toBeNull())
    expect(await asked).toMatchObject({ ok: false, code: 'timeout' })
    await vi.waitFor(() => expect(slow!.ctx.signal.aborted).toBe(true))
  }, TIMEOUT)

  it('with no window it says so at once, and never that the computer has no such action', async () => {
    expect(account.capability()).toEqual({ v: 1, read_error: expect.stringContaining('did not answer') })
    const started = Date.now()
    expect(await use('clipboard.read')).toMatchObject({ ok: false, code: 'no_answer', message: expect.stringMatching(/did not answer.*Nothing was done/) })
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(await account.ungrantedGroup('clipboard.read')).toBeNull()
    expect(await account.connect('clipboard')).toMatchObject({ ok: false, code: 'no_answer' })
  }, TIMEOUT)

  it('the link going away ends a running action at once as not answered, and stops it in the window', async () => {
    await window.connect('slow')
    const { dropLinks } = await attach()
    const asked = use('slow.do')
    await vi.waitFor(() => expect(slow).not.toBeNull())
    dropLinks()
    expect(await asked).toMatchObject({ ok: false, code: 'no_answer', message: expect.stringContaining('may already have been done') })
    await vi.waitFor(() => expect(slow!.ctx.signal.aborted).toBe(true))
    // What this computer can do is still known.
    expect(available('slow.do')).toBe(true)
  }, TIMEOUT)
})

it('the window runs nothing the person has not allowed, whatever was asked before', async () => {
  await window.accounts.answer({ op: 'run', run: 'r-2', action: 'slow.do', args: {}, callId: 'c' }, ACCOUNT)
  await expect(window.accounts.answer({ op: 'next', run: 'r-2' }, ACCOUNT)).resolves.toMatchObject({ outcome: { ok: false, code: 'not_granted' } })
  expect(slow).toBeNull()
}, TIMEOUT)

describe('the window shows another account', () => {
  it('refuses the account it left, whatever the person granted', async () => {
    await window.connect('clipboard')
    await attach()
    shown = false
    expect(await use('clipboard.read')).toMatchObject({ ok: false, code: 'not_granted', message: expect.stringContaining('another account') })
    expect(await account.connect('slow')).toMatchObject({ ok: false })
    expect(JSON.parse(readFileSync(join(home, 'device-action-grants.json'), 'utf8')).groups).toEqual({ clipboard: true })
  }, TIMEOUT)

  it('does not begin an action asked for right before the window left the account', async () => {
    await window.connect('slow')
    void window.accounts.answer({ op: 'run', run: 'r-3', action: 'slow.do', args: {}, callId: 'c' }, ACCOUNT)
    window.accounts.shown('account-b')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(slow).toBeNull()
  }, TIMEOUT)

  it('stops what was running and does not hand its result to the account left', async () => {
    await window.connect('slow')
    await attach()
    const asked = use('slow.do')
    await vi.waitFor(() => expect(slow).not.toBeNull())
    shown = false
    window.accounts.shown('account-b')
    expect(slow!.ctx.signal.aborted).toBe(true)
    slow!.finish({ ok: true, data: 'the other account\'s screen' })
    const result = await asked
    expect(result).toMatchObject({ ok: false, code: 'revoked', message: expect.stringContaining('another account') })
    expect(JSON.stringify(result)).not.toContain('screen')
  }, TIMEOUT)

  const groups = () => existsSync(join(home, 'device-action-grants.json')) ? JSON.parse(readFileSync(join(home, 'device-action-grants.json'), 'utf8')).groups : {}
  it.each([
    ['the window leaves the account', async () => { shown = false; window.accounts.shown('account-b') }],
    ['the link to the account is gone', async (dropLinks: () => void) => { dropLinks(); await vi.waitFor(() => expect(gone).toHaveBeenCalledWith(ACCOUNT)) }],
  ])('connects nothing when the system\'s prompt is answered after %s', async (_when, leave) => {
    const { dropLinks } = await attach()
    const person = Promise.withResolvers<Outcome>()
    const asked = Promise.withResolvers<void>()
    probe = () => { asked.resolve(); return person.promise }
    const connecting = account.connect('slow')
    await asked.promise
    await leave(dropLinks)
    person.resolve({ ok: true, data: null })
    expect(await connecting).toMatchObject({ ok: false })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(groups()).toEqual({})
    // It stays free to be connected by the account now shown, and by the person.
    probe = async () => ({ ok: true, data: null })
    expect(await window.connect('slow')).toEqual({ ok: true })
    expect(groups()).toEqual({ slow: true })
  }, TIMEOUT)

  it('leaves alone what the person connects in Settings', async () => {
    const person = Promise.withResolvers<Outcome>()
    probe = () => person.promise
    const connecting = window.connect('slow')
    window.accounts.shown('account-b')
    person.resolve({ ok: true, data: null })
    expect(await connecting).toEqual({ ok: true })
    expect(groups()).toEqual({ slow: true })
  }, TIMEOUT)

  it('keeps running what the shown account asked for', async () => {
    await window.connect('slow')
    await attach()
    const asked = use('slow.do')
    await vi.waitFor(() => expect(slow).not.toBeNull())
    window.accounts.shown(ACCOUNT)
    slow!.finish({ ok: true, data: 1 })
    expect(await asked).toMatchObject({ ok: true, data: 1 })
  }, TIMEOUT)
})
