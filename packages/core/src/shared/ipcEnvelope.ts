/**
 * @@@ipc-error - what an invoke handler's error looks like on the wire: plain data under one key. Kept free of imports so
 * a preload can read it too (ipcError.ts turns it back into an error in a page).
 */
export const IPC_ERROR = '__guguIpcError'

type Field = string | number | boolean
export type CarriedError = { kind?: string; name: string; message: string; fields: Record<string, Field>; cause?: CarriedError }
export type IpcErrorEnvelope = { [IPC_ERROR]: CarriedError }

export function isIpcErrorEnvelope(value: unknown): value is IpcErrorEnvelope {
  return typeof value === 'object' && value !== null && IPC_ERROR in value
}

/** For a preload's own invokes (its world gives nothing back to a page): the handler's error as a plain Error with its message. */
export function unwrapInPreload<T>(value: T): T {
  if (isIpcErrorEnvelope(value)) throw new Error(value[IPC_ERROR].message)
  return value
}
