import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { anySignal } from '../../../packages/core/src/shared/anySignal.ts'

const CHUNK_BYTES = 96 * 1024
const INTERVAL_MS = 2_000
const NO_DIRECTORY = 'ENOENT'

const sameConsent = (left, right) => left?.enabledAt === right?.enabledAt
  && left?.directory === right?.directory && left?.target === right?.target

async function openRecording(directory, name) {
  try { return await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW) }
  catch (error) {
    if (error.code === NO_DIRECTORY || error.code === 'ELOOP') return null
    throw error
  }
}

/** Watch only the locally enabled directory. Unchanged existing files are never sent. */
export function startRecordingStream({ config, send, signal: hostSignal, report }) {
  const cancel = new AbortController()
  const signal = anySignal([hostSignal, cancel.signal])
  let selected
  let running = false
  const files = new Map()
  function newFile(stat, before) {
    return {
      inode: stat.ino,
      id: randomUUID(),
      startedAt: Math.trunc(stat.birthtimeMs || stat.mtimeMs),
      observed: stat.size,
      sourceOffset: before ? stat.size : 0,
      received: 0,
      draining: !before,
    }
  }

  const sendPart = async (file, state, currentConfig) => {
    if (!state.draining || state.sourceOffset >= state.observed) return true
    const bytes = Buffer.alloc(Math.min(CHUNK_BYTES, state.observed - state.sourceOffset))
    const { bytesRead } = await file.read(bytes, 0, bytes.length, state.sourceOffset)
    if (signal.aborted || !sameConsent(await config(), currentConfig)) return false
    if (!bytesRead) return true
    const offset = await send(currentConfig.target, { recordingId: state.id, startedAt: state.startedAt,
      offset: state.received, data: bytes.subarray(0, bytesRead).toString('base64') }, signal)
    if (offset !== state.received + bytesRead) throw new Error('Desktop returned an invalid recording offset')
    state.received = offset
    state.sourceOffset += bytesRead
    report?.({ bytes: bytesRead, offset })
    return true
  }

  const scan = async () => {
    const next = await config()
    if (signal.aborted) return
    if (!sameConsent(next, selected)) { files.clear(); selected = next }
    if (!selected) return
    const entries = await readdir(selected.directory, { withFileTypes: true }).catch(error => {
      if (error.code === NO_DIRECTORY) return []
      throw error
    })
    const found = new Set()
    for (const item of entries) {
      if (!item.isFile() || !item.name.toLowerCase().endsWith('.mp3')) continue
      if (signal.aborted) return
      const file = await openRecording(selected.directory, item.name)
      if (!file) continue
      try {
        const stat = await file.stat()
        if (!stat.isFile()) continue
        found.add(item.name)
        let state = files.get(item.name)
        if (!state || state.inode !== stat.ino || stat.size < state.observed) {
          // Old recordings, including partial bytes from before consent, must not become uploads at startup.
          state = newFile(stat, (stat.birthtimeMs || stat.mtimeMs) < selected.enabledAt)
          files.set(item.name, state)
        }
        if (state.observed < stat.size) state.draining = true
        state.observed = stat.size
        if (!await sendPart(file, state, selected)) return
      } finally { await file.close() }
    }
    for (const name of files.keys()) if (!found.has(name)) files.delete(name)
  }

  const pulse = async () => {
    if (running || signal.aborted) return
    running = true
    try { await scan() }
    catch (error) {
      if (!signal.aborted) report?.({ failed: true, code: typeof error.code === 'string' ? error.code : 'sync_failed' })
    } finally { running = false }
  }
  const timer = setInterval(() => { void pulse() }, INTERVAL_MS)
  timer.unref?.()
  return {
    pulse, // Launch immediately after subscribing; the 2s schedule never overlaps a transfer.
    stop() { cancel.abort(); clearInterval(timer) },
  }
}
