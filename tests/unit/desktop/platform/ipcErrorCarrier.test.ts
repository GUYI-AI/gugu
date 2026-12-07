// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { FileReadRevokedError } from '@gugu/core/shared/fileResolver'
import { IpcError, carryError, fromIpc, handleIpc, throughIpc } from '@gugu/core/shared/ipcError'
import { IPC_ERROR, unwrapInPreload } from '@gugu/core/shared/ipcEnvelope'
import { electronBridge } from '../../../../apps/desktop/src/platform/electronBridge'
import { failureOf } from '../../../../apps/desktop/src/lib/outbox/core'
import { folderRuleSendRefusal } from '../../../../apps/desktop/src/lib/files/folderRuleRefusal'
import { serverDenial } from '../../../../apps/desktop/src/lib/account/userFacingError'

// @@@ipc-error: Electron gives a page only the message of an error a main-process handler throws (measured on Electron 45
// with contextIsolation: no name, code, status or cause, through invoke and again through contextBridge). Plain data
// crosses both whole. So the handler's error goes as data and the page throws it again, whole.

type Registered = (event: unknown, ...args: unknown[]) => Promise<unknown>

/** One channel, registered as main does, answered across a copy of the wire (structured clone keeps plain data only). */
function channel(handler: (...args: unknown[]) => unknown) {
  let registered: Registered | undefined
  handleIpc({ handle: (_channel: string, fn: unknown) => { registered = fn as Registered } } as never, 'test:channel', (_event, ...args) => handler(...args))
  return (...args: unknown[]) => registered!({}, ...args).then(answer => structuredClone(answer))
}

class PostgrestLike extends Error {
  code = '42501'
  status = 403
  hint = 'not a member'
  details = { nested: true }
}

describe('an invoke handler\'s error crosses to the page whole', () => {
  afterEach(() => { delete window.electronAPI })

  it('passes a value through untouched', async () => {
    const invoke = channel(() => ({ ok: true, rows: [1, 2] }))
    await expect(fromIpc(invoke())).resolves.toEqual({ ok: true, rows: [1, 2] })
  })

  it('throws an unknown error again as an IpcError with its name, message and plain fields', async () => {
    const invoke = channel(() => { throw new PostgrestLike('permission denied for table messages') })
    const error = await fromIpc(invoke()).catch((thrown: unknown) => thrown) as IpcError & Record<string, unknown>
    expect(error).toBeInstanceOf(IpcError)
    expect(error.message).toBe('permission denied for table messages')
    expect(error.name).toBe('Error')
    expect([error.code, error.status, error.hint]).toEqual(['42501', 403, 'not a member'])
    expect(error.details).toBeUndefined()
  })

  it('throws the classes pages tell apart as those classes, fields and all', async () => {
    const refused = channel(() => { throw new AttachmentsError('declare', 413, 'file_too_large', 'over the server limit') })
    const error = await fromIpc(refused()).catch((thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(AttachmentsError)
    expect(error).toMatchObject({ route: 'declare', status: 413, code: 'file_too_large', reason: 'over the server limit', message: 'attachments/declare: over the server limit' })

    const revoked = channel(async () => { throw new FileReadRevokedError('gone') })
    const second = await fromIpc(revoked()).catch((thrown: unknown) => thrown)
    expect(second).toBeInstanceOf(FileReadRevokedError)
    expect(second).toMatchObject({ reason: 'gone', message: 'gone' })
  })

  it('keeps one level of cause and a renamed error\'s name', async () => {
    const invoke = channel(() => {
      const inner = Object.assign(new Error('server is older than this app'), { code: 'server_outdated' })
      const outer = new Error('preview failed', { cause: inner })
      outer.name = 'TranscriptAccessError'
      throw outer
    })
    const error = await fromIpc(invoke()).catch((thrown: unknown) => thrown) as Error & { cause: Error & { code: string } }
    expect(error.name).toBe('TranscriptAccessError')
    expect(error.cause).toBeInstanceOf(IpcError)
    expect([error.cause.message, error.cause.code]).toEqual(['server is older than this app', 'server_outdated'])
  })

  it('carries a thrown non-error as its text', () => {
    expect(carryError('offline')).toEqual({ name: 'Error', message: 'offline', fields: {} })
  })

  it('gives the page the bridge with every promise answer going through the envelope', async () => {
    const raw = { invoke: vi.fn(async () => ({ [IPC_ERROR]: carryError(Object.assign(new Error('nope'), { code: 'server_outdated' })) })), eventSend: vi.fn(() => undefined), version: 3 }
    window.electronAPI = raw as never
    const bridge = electronBridge()!
    expect(electronBridge()).toBe(bridge)
    await expect(bridge.invoke('x')).rejects.toMatchObject({ code: 'server_outdated', message: 'nope' })
    expect(bridge.eventSend('y', 1)).toBeUndefined()
    expect(raw.eventSend).toHaveBeenCalledWith('y', 1)
    expect((throughIpc(raw) as unknown as { version: number }).version).toBe(3)
    raw.eventSend = vi.fn(() => undefined)
    bridge.eventSend('z', 2)
    expect(raw.eventSend).toHaveBeenCalledWith('z', 2)
    expect(Object.isFrozen(Object.freeze(raw)) && throughIpc(raw).invoke).toBeTypeOf('function')
    delete window.electronAPI
    expect(electronBridge()).toBeUndefined()
  })

  it('makes a preload\'s own invoke fail with the message instead of resolving to the envelope', () => {
    expect(() => unwrapInPreload({ [IPC_ERROR]: carryError(new Error('handler broke')) })).toThrow('handler broke')
    expect(unwrapInPreload({ ok: true })).toEqual({ ok: true })
  })

  // What reads the error in the page judges it by its fields: before, all of them saw a bare message.
  it('lets the outbox and the send notice tell a server refusal from no answer', async () => {
    const refusal = channel(() => { throw Object.assign(new Error('new row violates row-level security policy'), { code: '42501', status: 403 }) })
    expect(failureOf(await fromIpc(refusal()).catch((thrown: unknown) => thrown))).toMatchObject({ reason: 'rejected' })
    const offline = channel(() => { throw new TypeError('fetch failed') })
    expect(failureOf(await fromIpc(offline()).catch((thrown: unknown) => thrown))).toMatchObject({ reason: 'unreachable' })
    const denied = channel(() => { throw Object.assign(new Error('not friends'), { code: 'P0001', hint: 'dm_friendship_required' }) })
    expect(serverDenial(await fromIpc(denied()).catch((thrown: unknown) => thrown))).toBe('dm_friendship_required')
  })

  it('says what a folder rule said when it refuses a published file', async () => {
    const rule = channel(() => { throw new AttachmentsError('publish', 400, 'workspace_rule_denied', 'denied by rule', JSON.stringify({ message: 'no videos here' })) })
    expect(folderRuleSendRefusal(await fromIpc(rule()).catch((thrown: unknown) => thrown))).toContain('no videos here')
  })
})
