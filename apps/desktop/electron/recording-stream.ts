import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'

export const RECORDING_CHUNK = 'recording-stream.chunk'
export const RECORDING_STATUS = 'recording-stream.status'
export const RECORDING_PUBLISH = 'recording-stream.publish'
export const RECORDING_INTERRUPT = 'recording-stream.interrupt'
const CHUNK_BYTES = 96 * 1024
const BOUNDARY_BYTES = 8
const RECEIPT = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
type RecordingId = { recordingId: string; startedAt: number }
type RecordingChunk = RecordingId & { offset: number; data: string }
type Handler = NonNullable<DeviceRpcHandlers[string]>
type File = Awaited<ReturnType<typeof open>>

function parseId(value: unknown): RecordingId | null {
  if (typeof value !== 'object' || !value) return null
  const { recordingId, startedAt } = value as Partial<RecordingId>
  if (typeof recordingId !== 'string' || !UUID.test(recordingId)
    || typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt)
    || startedAt < Date.UTC(2000, 0, 1) || startedAt > Date.now() + 24 * 60 * 60 * 1_000) return null
  return { recordingId, startedAt }
}

function parseChunk(value: unknown): { offset: number; bytes: Buffer } | null {
  const { offset, data } = value as Partial<RecordingChunk>
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
    || typeof data !== 'string' || !data || data.length > CHUNK_BYTES / 3 * 4) return null
  const bytes = Buffer.from(data, 'base64')
  if (!bytes.length || bytes.length > CHUNK_BYTES || bytes.toString('base64') !== data
    || !Number.isSafeInteger(offset + bytes.length)) return null
  return { offset, bytes }
}

const refused = (code: string, message: string) => ({ error: { code, message } })
const missing = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
const present = (path: string) => stat(path).then(() => true, error => { if (missing(error)) return false; throw error })
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const fileChanged = () => refused('recording_conflict', 'Recording data does not match')

async function boundary(file: File, position: number) {
  if (position < 0) return 0
  const bytes = Buffer.alloc(BOUNDARY_BYTES)
  if ((await file.read(bytes, 0, bytes.length, position)).bytesRead !== bytes.length) return NaN
  const offset = Number(bytes.readBigUInt64BE())
  return Number.isSafeInteger(offset) ? offset : NaN
}

// Write-ahead chunk boundaries survive a lost reply or a receiver restart. The
// journal has no audio or trusted digest: all receipt hashes come from the file.
async function reserveBoundary(path: string, size: number, offset: number, end: number) {
  let file: File
  try {
    const create = size === 0 ? constants.O_CREAT : 0
    file = await open(path, constants.O_RDWR | create | constants.O_NOFOLLOW, 0o600)
  } catch (error) { if (missing(error)) return false; throw error }
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size % BOUNDARY_BYTES) return false
    const last = await boundary(file, info.size - BOUNDARY_BYTES)
    if (last === end) return await boundary(file, info.size - 2 * BOUNDARY_BYTES) === offset
    if (last !== size || offset !== size) return false
    const bytes = Buffer.alloc(BOUNDARY_BYTES)
    bytes.writeBigUInt64BE(BigInt(end))
    if ((await file.write(bytes, 0, bytes.length, info.size)).bytesWritten !== bytes.length) return false
    await file.sync()
    return true
  } finally { await file.close() }
}

async function receipt(file: File, journal: string, size: number) {
  const hash = createHash('sha256')
  if (!size) return hash.digest('hex')
  let ends: File
  try { ends = await open(journal, constants.O_RDONLY | constants.O_NOFOLLOW) }
  catch (error) { if (missing(error)) return null; throw error }
  try {
    const info = await ends.stat()
    if (!info.isFile() || info.size % BOUNDARY_BYTES) return null
    const bytes = Buffer.alloc(CHUNK_BYTES)
    let offset = 0
    for (let position = 0; position < info.size && offset < size; position += BOUNDARY_BYTES) {
      const end = await boundary(ends, position)
      const length = end - offset
      if (!(length > 0 && length <= bytes.length && end <= size)) return null
      if ((await file.read(bytes, 0, length, offset)).bytesRead !== length) return null
      hash.update(digest(bytes.subarray(0, length)), 'hex')
      offset = end
    }
    return offset === size ? hash.digest('hex') : null
  } finally { await ends.close() }
}

async function status(path: string) {
  let file: File
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW) }
  catch (error) { if (missing(error)) return { result: { exists: false, offset: 0 } }; throw error }
  try {
    const info = await file.stat()
    if (!info.isFile()) return fileChanged()
    const proof = await receipt(file, `${path}.ranges`, info.size)
    const after = await file.stat()
    if (!proof || info.size !== after.size || info.ctimeMs !== after.ctimeMs) return fileChanged()
    return { result: { exists: true, offset: info.size, proof } }
  } finally { await file.close() }
}

async function append(path: string, offset: number, bytes: Buffer, logged?: (event: { bytes: number; offset: number }) => void) {
  let file: File
  try { file = await open(path, constants.O_RDWR | (offset === 0 ? constants.O_CREAT : 0) | constants.O_NOFOLLOW, 0o600) }
  catch (error) { if (missing(error)) return refused('recording_missing', 'Previously received recording is missing'); throw error }
  try {
    const info = await file.stat()
    if (!info.isFile() || offset > info.size) return fileChanged()
    const existing = Math.min(info.size - offset, bytes.length)
    if (existing) {
      const overlap = Buffer.alloc(existing)
      const { bytesRead } = await file.read(overlap, 0, existing, offset)
      if (bytesRead !== existing || !overlap.equals(bytes.subarray(0, existing))) return fileChanged()
    }
    if (existing < bytes.length && !await reserveBoundary(`${path}.ranges`, info.size, offset, offset + bytes.length)) return fileChanged()
    let written = existing
    while (written < bytes.length) {
      const result = await file.write(bytes, written, bytes.length - written, offset + written)
      if (!result.bytesWritten) throw new Error('Recording made no write progress')
      written += result.bytesWritten
    }
    await file.sync()
    if (written > existing) logged?.({ bytes: written - existing, offset: offset + written })
    return { result: { offset: offset + bytes.length } }
  } finally { await file.close() }
}

async function publish(path: string, payload: unknown) {
  const { offset, proof } = payload as { offset?: number; proof?: unknown }
  if (!Number.isSafeInteger(offset) || !offset || offset < 1 || typeof proof !== 'string' || !RECEIPT.test(proof))
    return refused('invalid_payload', 'Invalid recording proof')
  if (await present(`${path}.interrupted`)) return refused('recording_interrupted', 'Recording has been interrupted')
  const stage = `${path}.pending`
  const file = await open(stage, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stored = await file.stat()
    if (!stored.isFile() || stored.size !== offset) return fileChanged()
  } finally { await file.close() }

  // Publish a separate immutable snapshot. Future chunks must never extend it in place.
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await copyFile(stage, temporary, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    const copy = await open(temporary, constants.O_RDWR | constants.O_NOFOLLOW)
    try {
      const before = await copy.stat()
      if (!before.isFile() || before.size !== offset || await receipt(copy, `${stage}.ranges`, offset) !== proof) return fileChanged()
      const after = await copy.stat()
      if (before.size !== after.size || before.ctimeMs !== after.ctimeMs) return fileChanged()
      await copy.sync()
    } finally { await copy.close() }
    await rename(temporary, path)
    return { result: { offset } }
  } finally { await rm(temporary, { force: true }) }
}

/** Receiver engine. The device RPC entry point needs an authenticated producer before it is enabled. */
export function createRecordingStreamHandlers(deps: {
  directory: string
  ownerId(): Promise<string | null>
  logged?(event: { bytes: number; offset: number }): void
}): DeviceRpcHandlers {
  const writes = new Map<string, Promise<unknown>>()
  const handle = (action: (path: string, dir: string, payload: unknown) => ReturnType<Handler>): Handler => async (payload, { request }) => {
    const owner = await deps.ownerId()
    if (!owner || request.user_id !== owner || !UUID.test(owner)) return refused('forbidden', 'Recording does not belong to the signed-in account')
    const id = parseId(payload)
    if (!id) return refused('invalid_payload', 'Invalid recording stream')
    const dir = join(deps.directory, owner)
    const date = new Date(id.startedAt).toISOString().replace(/[:.]/g, '-')
    const path = join(dir, `${date}-${id.recordingId}.mp3`)
    const previous = writes.get(path)
    const write = (async () => {
      if (previous) await previous.catch(() => undefined)
      if (await deps.ownerId() !== owner) return refused('forbidden', 'Recording account changed')
      return action(path, dir, payload)
    })()
    writes.set(path, write)
    try { return await write }
    finally { if (writes.get(path) === write) writes.delete(path) }
  }
  return {
    [RECORDING_STATUS]: handle(async path => {
      if (await present(`${path}.interrupted`)) return { result: { interrupted: true } }
      return status(`${path}.pending`)
    }),
    [RECORDING_PUBLISH]: handle((path, _dir, payload) => publish(path, payload)),
    [RECORDING_INTERRUPT]: handle(async path => {
      if (await present(`${path}.pending`)) await writeFile(`${path}.interrupted`, '', { mode: 0o600, flush: true, flag: 'wx' })
        .catch(error => { if (error.code !== 'EEXIST') throw error })
      return { result: { interrupted: true } }
    }),
    [RECORDING_CHUNK]: handle(async (path, dir, payload) => {
      const part = parseChunk(payload)
      if (!part) return refused('invalid_payload', 'Invalid recording bytes')
      if (await present(`${path}.interrupted`)) return refused('recording_interrupted', 'Recording has been interrupted')
      await mkdir(dir, { recursive: true, mode: 0o700 })
      return append(`${path}.pending`, part.offset, part.bytes, deps.logged)
    }),
  }
}
