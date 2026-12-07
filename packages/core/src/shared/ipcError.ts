import { AttachmentsError } from '../cloud/attachmentsApi'
import { FileReadRevokedError, MissingFileObjectError } from './fileResolver'
import { FileIntegrityError } from './fileRevision'
import { IPC_ERROR, isIpcErrorEnvelope, type CarriedError } from './ipcEnvelope'

/**
 * @@@ipc-error - an error from Electron's main process, whole in a page. ipcRenderer.invoke and contextBridge both keep plain
 * data whole but turn any Error into a bare message (no name, code, status, cause; measured on Electron 45 with
 * contextIsolation). So a handler's error crosses as data (main: handleIpc, below) and becomes an error again in the page's own
 * world (renderer: platform/electronBridge), with every field it was thrown with.
 */
/** Each handler declares its own argument types, as ipcMain.handle's do (`never` takes any of them). */
type Handler<E> = (event: E, ...args: never[]) => unknown
/** ipcMain, or a host's stand-in for it (the session host's HostIpcMain, the RPC router's target). */
type Registrar<E> = { handle(channel: string, listener: (event: E, ...args: unknown[]) => unknown): void }

/**
 * Every invoke channel is registered here (main process): what the handler returns goes back as it is; what it throws
 * goes back as data, because Electron would hand the page only its message. The page's bridge (renderer:
 * platform/electronBridge) throws it again there. Not here: classifying, translating or logging the error.
 */
export function handleIpc<E>(ipc: Registrar<E>, channel: string, handler: Handler<E>): void {
  // eslint-disable-next-line no-restricted-syntax -- the one registration every invoke channel goes through.
  ipc.handle(channel, async (event: E, ...args: unknown[]) => {
    try {
      return await handler(event, ...(args as never[]))
    } catch (error) {
      return { [IPC_ERROR]: carryError(error) }
    }
  })
}

/** Errors pages tell apart by class: they arrive as that class. Any other error arrives as an IpcError with its fields. */
const CROSSING = { AttachmentsError, FileReadRevokedError, MissingFileObjectError, FileIntegrityError } as const
type CrossingKind = keyof typeof CROSSING

/** The error as data: its name, message, own plain fields (code, status, reason, …) and, one level down, its cause. */
export function carryError(error: unknown, depth = 0): CarriedError {
  if (!(error instanceof Error)) return { name: 'Error', message: String(error), fields: {} }
  const fields: CarriedError['fields'] = {}
  for (const [key, value] of Object.entries(error)) {
    if (key !== 'name' && key !== 'message' && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) fields[key] = value
  }
  const kind = (Object.keys(CROSSING) as CrossingKind[]).find(key => error instanceof CROSSING[key])
  const cause = depth < 1 && error.cause !== undefined ? carryError(error.cause, depth + 1) : undefined
  return { ...(kind ? { kind } : {}), name: error.name, message: error.message, fields, ...(cause ? { cause } : {}) }
}

/** A main-process error that is none of the crossing classes: its name, message and fields as it was thrown. */
export class IpcError extends Error {}

/** The error again, in this world: its class when it is one pages tell apart, else an IpcError; fields and cause kept. */
export function rebuildError(carried: CarriedError): Error {
  const error: Error = carried.kind && carried.kind in CROSSING ? Object.create(CROSSING[carried.kind as CrossingKind].prototype) as Error : new IpcError(carried.message)
  Object.defineProperty(error, 'message', { value: carried.message, writable: true, configurable: true })
  Object.assign(error, carried.fields)
  if (carried.name !== error.name) Object.defineProperty(error, 'name', { value: carried.name, writable: true, configurable: true })
  if (carried.cause) Object.defineProperty(error, 'cause', { value: rebuildError(carried.cause), writable: true, configurable: true })
  return error
}

/** An invoke's answer in a page: the handler's value, or its error thrown again as itself. */
export async function fromIpc<T>(answer: Promise<T>): Promise<T> {
  const value = await answer
  if (isIpcErrorEnvelope(value)) throw rebuildError(value[IPC_ERROR])
  return value
}

const bridges = new WeakMap<object, object>()
const members = new WeakMap<object, unknown>()

/**
 * A host bridge as the page uses it (renderer: platform/electronBridge): every member as it is, except that what a function
 * answers by promise goes through fromIpc, so a main-process handler's error is thrown here as itself (class, code, status,
 * cause), not as the bare message Electron hands over. Members are read live from the bridge; one wrapper per bridge and per
 * function.
 */
export function throughIpc<T extends object>(bridge: T): T {
  let out = bridges.get(bridge)
  if (!out) {
    // An empty target: the bridge contextBridge hands over may be frozen, and a Proxy of a frozen object must answer its own members.
    out = new Proxy({}, { get: (_, key) => throughIpcMember(bridge, Reflect.get(bridge, key)), has: (_, key) => key in bridge })
    bridges.set(bridge, out)
  }
  return out as T
}

function throughIpcMember(bridge: object, member: unknown): unknown {
  if (typeof member !== 'function') return member
  let out = members.get(member)
  if (!out) {
    out = (...args: unknown[]) => {
      const answer: unknown = member.apply(bridge, args)
      return answer instanceof Promise ? fromIpc(answer) : answer
    }
    members.set(member, out)
  }
  return out
}
