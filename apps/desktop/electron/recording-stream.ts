import { constants } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import type { DeviceRpcHandlers } from '@gugu/core/cloud/deviceRpcResponder'

export const RECORDING_CHUNK = 'recording-stream.chunk'
const CHUNK_BYTES = 96 * 1024
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

type RecordingChunk = { recordingId: string; startedAt: number; offset: number; data: string }

function parseChunk(value: unknown): RecordingChunk | null {
  if (typeof value !== 'object' || !value) return null
  const { recordingId, startedAt, offset, data } = value as Partial<RecordingChunk>
  if (typeof recordingId !== 'string' || !UUID.test(recordingId)
    || typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt)
    || startedAt < Date.UTC(2000, 0, 1) || startedAt > Date.now() + 24 * 60 * 60 * 1_000
    || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
    || typeof data !== 'string' || !data || data.length > CHUNK_BYTES / 3 * 4) return null
  return { recordingId, startedAt, offset, data }
}

/** A recording belongs to the account currently receiving it, and filenames are generated here, never on the phone. */
export function createRecordingStreamHandlers(deps: {
  directory: string
  ownerId(): Promise<string | null>
  logged?(event: { bytes: number; offset: number }): void
}): DeviceRpcHandlers {
  const writes = new Map<string, Promise<number>>()
  return {
    [RECORDING_CHUNK]: async (payload, { request }) => {
      const owner = await deps.ownerId()
      const part = parseChunk(payload)
      if (!owner || request.user_id !== owner || !UUID.test(owner)) {
        return { error: { code: 'forbidden', message: 'Recording does not belong to the signed-in account' } }
      }
      if (!part) return { error: { code: 'invalid_payload', message: 'Invalid recording chunk' } }
      const bytes = Buffer.from(part.data, 'base64')
      if (!bytes.length || bytes.length > CHUNK_BYTES || bytes.toString('base64') !== part.data
        || !Number.isSafeInteger(part.offset + bytes.length)) {
        return { error: { code: 'invalid_payload', message: 'Invalid recording bytes' } }
      }
      const dir = join(deps.directory, owner)
      const date = new Date(part.startedAt).toISOString().replace(/[:.]/g, '-')
      const path = join(dir, `${date}-${part.recordingId}.mp3`)
      const previous = writes.get(path)
      const write = (async () => {
        // Explicitly serialize offsets for this file, including a lost reply or separate reattached pipe.
        if (previous) await previous.catch(() => undefined)
        if (await deps.ownerId() !== owner) throw new Error('Recording account changed')
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const file = await open(path, constants.O_RDWR | (part.offset === 0 ? constants.O_CREAT : 0) | constants.O_NOFOLLOW, 0o600)
        try {
          const stat = await file.stat()
          if (!stat.isFile() || part.offset > stat.size) throw new Error('Recording chunk arrived out of order')
          const existing = Math.min(stat.size - part.offset, bytes.length)
          if (existing) {
            const overlap = Buffer.alloc(existing)
            const { bytesRead } = await file.read(overlap, 0, existing, part.offset)
            if (bytesRead !== existing || !overlap.equals(bytes.subarray(0, existing))) {
              throw new Error('Recording chunk differs from bytes already received')
            }
          }
          let written = existing
          while (written < bytes.length) {
            const result = await file.write(bytes, written, bytes.length - written, part.offset + written)
            if (!result.bytesWritten) throw new Error('Recording made no write progress')
            written += result.bytesWritten
          }
          await file.sync()
          if (written > existing) {
            deps.logged?.({ bytes: written - existing, offset: part.offset + written })
          }
          return part.offset + bytes.length
        } finally {
          await file.close()
        }
      })()
      writes.set(path, write)
      try { return { result: { offset: await write } } }
      finally { if (writes.get(path) === write) writes.delete(path) }
    },
  }
}
