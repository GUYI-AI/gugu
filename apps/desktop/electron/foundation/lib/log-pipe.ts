import { closeSync, constants, open, writeSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { execFile, spawn } from '@gugu/core/local/childProcess'
import { LOG_WRITER_FILE, type LogPipeMessage, type LogRecord } from './log-pipe-protocol.mts'

const openFd = promisify(open)
const createFifo = promisify(execFile)
const retryCell = new Int32Array(new SharedArrayBuffer(4))
const flushes = new Map<number, () => void>()
let nextFlush = 0
let pipeFd: number | undefined
let startup: Promise<boolean> | undefined

function disconnect(): void {
  const fd = pipeFd
  pipeFd = undefined
  if (fd !== undefined) closeSync(fd)
  for (const done of flushes.values()) done()
  flushes.clear()
}

function send(message: LogPipeMessage): boolean {
  const fd = pipeFd
  if (fd === undefined) return false
  const frame = Buffer.from(JSON.stringify(message) + '\n')
  // A completed call has copied the entire frame into the kernel pipe. An
  // independent reader can still drain it after native termination here.
  for (let offset = 0; offset < frame.length;) {
    try {
      const written = writeSync(fd, frame, offset, frame.length - offset)
      if (written === 0) {
        disconnect()
        return false
      }
      offset += written
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'EINTR') continue
      if (error instanceof Error && 'code' in error && error.code === 'EAGAIN') {
        // Wait for the reader to make room without queueing unsent bytes here.
        Atomics.wait(retryCell, 0, 0, 1)
        continue
      }
      disconnect()
      return false
    }
  }
  return true
}

async function start(entry: string): Promise<boolean> {
  const directory = await mkdtemp(join(tmpdir(), 'gugu-log-'))
  try {
    const pipe = join(directory, 'records')
    await createFifo('/usr/bin/mkfifo', ['-m', '600', pipe])
    const child = spawn(process.execPath, [entry, pipe], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    })
    let stopped = false
    const readerClosed = () => { stopped = true; disconnect() }
    child.once('exit', readerClosed)
    child.once('error', readerClosed)
    child.unref()
    if (child.stdout instanceof Socket) child.stdout.unref()
    const acknowledgements = createInterface({ input: child.stdout })
    acknowledgements.on('line', line => {
      const id = Number(line)
      flushes.get(id)?.()
      flushes.delete(id)
    })
    // The child opens its end asynchronously. Opening nonblocking avoids
    // leaving a thread stuck in open() if the child exits during bootstrap.
    for (let attempt = 0; attempt < 200 && !stopped; attempt += 1) {
      try {
        const fd = await openFd(pipe, constants.O_WRONLY | constants.O_NONBLOCK)
        if (stopped) { closeSync(fd); return false }
        pipeFd = fd
        return true
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENXIO')) throw error
      }
      await delay(10)
    }
    return false
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export function startDetachedLogWriter(
  entry = join(dirname(fileURLToPath(import.meta.url)), LOG_WRITER_FILE),
): Promise<boolean> {
  startup ??= start(entry).catch(() => { disconnect(); return false })
  return startup
}

export function isDetachedLogWriterActive(): boolean {
  return pipeFd !== undefined
}

export function forwardLogRecord(record: LogRecord): boolean {
  return send(record)
}

export async function flushDetachedLogWriter(): Promise<void> {
  if (pipeFd === undefined) return
  const id = ++nextFlush
  await new Promise<void>(resolve => {
    flushes.set(id, resolve)
    if (!send({ flush: id })) {
      flushes.delete(id)
      resolve()
    }
  })
}
