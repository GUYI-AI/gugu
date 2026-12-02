import { randomUUID } from 'node:crypto'
import { createDeviceRpcRequestEnvelope, parseDeviceRpcReply, type DeviceRpcError } from '@gugu/core/cloud/deviceRpcProtocol'
import { requireFileRange, requireFileRevision, type FileBytes, type FileContext, type FileRevision } from '@gugu/core/shared/fileResolver'
import type { SharedSshLinks } from './device-rpc-requester'
import { PROJECT_FILE_STREAM } from './projectFileHost'

export type HeldFileSshLinks = Pick<SharedSshLinks, 'tap' | 'send' | 'open'> & {
  /** Real owner SSH mappings only; tunnels and connections from another account are excluded. */
  owned(deviceId: string, accountId: string): Promise<boolean>
  /** The open link's remote protocol (null = not open or not said). */
  protocol(deviceId: string): number | null
  /** A read in progress holds the link: the window closing its own use of it waits until the last hold is released. */
  hold(deviceId: string): () => void
}

/** How many times a read starts over from where it got (the link dropped, or nothing came for STREAM_STALL_MS). */
const STREAM_ATTEMPTS = 6
const STREAM_STALL_MS = 30_000
/** No bytes for this long: the reader is told the line is stuck (and told again it moves when the next piece lands). */
export const STALL_NOTICE_MS = 3_000
/** The reader's window: about this long at its measured rate (the server keeps no more than it on the line). */
const WINDOW_MS = 2_000
const MIN_WINDOW = 256 * 1024, MAX_WINDOW = 32 * 1024 * 1024
const ACK_EVERY_BYTES = 256 * 1024

/**
 * A version kept on a machine this account reaches over its own SSH link: read over that link and nowhere else (owner
 * 11-22: one path, the file never goes to the cloud). A link that is down is opened again; a read that keeps failing says
 * so. Not an owned SSH machine = null (the resolver's other paths are for those). The stream holds the link until it is
 * disposed; its reader verifies the bytes against the sha as it keeps them.
 */
export function ownSshFileProvider(links: HeldFileSshLinks) {
  return async (revision: FileRevision, context: FileContext) => {
    const deviceId = revision.host_device_id!, accountId = context.actor.accountId
    if (context.actor.actorId !== accountId || revision.host_account_id !== accountId || !await links.owned(deviceId, accountId)) return null
    const release = links.hold(deviceId)
    try {
      await openLink(links, deviceId)
      // One stream of raw bytes; a server below MIN_SERVER_PROTOCOL refuses it as outdated (no part reader to fall back on).
      const source = await openProjectFileStream(revision, { links, deviceId, accountId, signal: context.signal }, context.progress)
      return { ...source, async dispose() { try { await source.dispose() } finally { release() } } }
    } catch (error) { release(); throw error } // The window still owns the SSH link.
  }
}

/**
 * A stream of a file on a machine this desktop reaches over a device link, for a reader in main that is not the file
 * resolver (a working copy's file: `files.stream`). It holds the link while it is read; disposing lets go. Whether the
 * machine is reached over a link (`reaches`) is the same rule the requester's pipe uses (main.ts `linkReaches`), so a
 * read never picks a path from how the link is doing: on a linked machine it streams or fails loudly. Not linked =
 * `linked` is false, and that machine is read the way its channel goes (`@@@cloud-only-pieces` in app-files.ts).
 */
export function remoteFileStreams(links: () => HeldFileSshLinks | null, account: () => Promise<string>,
  reaches: (deviceId: string) => Promise<boolean>) {
  const linkOf = () => {
    const held = links()
    if (!held) throw new Error('The SSH connection to this machine is not available (no device links yet)')
    return held
  }
  return {
    /**
     * A linked machine; it opens the link to ask, as the read will use it. Its file is streamed over that link: a server
     * below MIN_SERVER_PROTOCOL refuses the stream as outdated (and is upgraded), it is not read another way.
     */
    async linked(deviceId: string): Promise<boolean> {
      if (!await reaches(deviceId)) return false
      const held = linkOf()
      await openLink(held, deviceId)
      if (held.protocol(deviceId) === null) throw new Error('The SSH connection to this machine closed while it was opened')
      return true
    },
    async open(deviceId: string, type: string, request: (offset: number, stream: string, etag?: string) => Record<string, unknown>, pin: { etag?: string }, from: number, signal?: AbortSignal): Promise<LinkStream> {
      const accountId = await account(), held = linkOf()
      const release = held.hold(deviceId)
      try {
        await openLink(held, deviceId)
        const source = await openLinkStream({ links: held, deviceId, accountId, signal }, type, request, pin, undefined, from)
        return { ...source, async dispose() { try { await source.dispose() } finally { release() } } }
      } catch (error) { release(); throw error }
    },
  }
}

async function openLink(links: Pick<HeldFileSshLinks, 'open'>, deviceId: string) {
  const opened = await links.open(deviceId)
  if (!opened.ok && !opened.controlOnly) throw new Error(`The SSH connection to this machine is not available (${opened.reason})`)
}

/**
 * @@@file-stream - a held version as one stream of raw bytes over the device link (`file.stream`, protocol 19); the
 * stream's head says its etag (a server without the head refuses a request with no etag), and a file of another size than the held one is refused. The stream itself
 * is `openLinkStream`.
 */
export async function openProjectFileStream(revision: FileRevision, line: StreamLine, progress?: FileContext['progress']): Promise<FileBytes> {
  requireFileRevision(revision)
  const ref = { item_id: revision.item_id!, version: revision.version! }
  return openLinkStream(line, PROJECT_FILE_STREAM, (offset, stream, etag) => ({ ref, offset, stream, ...(etag ? { etag } : {}) }), { size: revision.size_bytes }, progress)
}

type StreamLine = { links: HeldFileSshLinks; deviceId: string; accountId: string; signal?: AbortSignal }
export type StreamVersion = { size: number; etag: string }
type LinkStream = FileBytes & { etag: string }

/**
 * What a server from before the stream head answers a stream request that names no version (its streamers required an etag):
 * read from that answer, not from the version number the link reports, so the read fails on what the machine said.
 */
const OLD_SERVER_REFUSAL = /^Invalid (working copy |file )?stream request$/
function serverOutdated(): Error {
  return Object.assign(new Error('Gugu on this machine is too old to stream its files: update it, then open the file again'), { code: 'server_outdated' })
}

/** A stream's head (`<type>.head`, device-link-host.ts): the version the machine streams, before its first piece. */
function streamHead(message: unknown, type: string, stream: string): StreamVersion | null {
  const outer = message && typeof message === 'object' ? message as { payload?: unknown } : null
  const head = (outer?.payload && typeof outer.payload === 'object' ? outer.payload : outer) as { type?: unknown; stream?: unknown; size?: unknown; etag?: unknown } | null
  if (head?.type !== `${type}.head` || head.stream !== stream) return null
  if (!Number.isSafeInteger(head.size) || (head.size as number) < 0 || typeof head.etag !== 'string') throw new Error('Invalid file stream head')
  return { size: head.size as number, etag: head.etag }
}

type StreamOutcome = 'done' | 'again'
type StreamPin = { size?: number; etag?: string }
type StreamRequest = (offset: number, stream: string, etag?: string) => Record<string, unknown>
type StreamTap = Parameters<HeldFileSshLinks['tap']>[1]
type StreamPiece = Parameters<NonNullable<StreamTap['onData']>>[0]

type LinkReadState = {
  pieces: Buffer[]
  version: StreamVersion | null
  buffered: number
  received: number
  consumed: number
  failure: Error | null
  finished: boolean
  stalled: boolean
}

type LinkTransfer = {
  line: StreamLine
  type: string
  request: StreamRequest
  pin: StreamPin
  progress: FileContext['progress']
  state: LinkReadState
  notify: () => void
  headed: (version: StreamVersion) => void
  stuck: () => void
  send: (type: string, payload: unknown) => boolean
}

type LinkAttempt = {
  stream: string
  requestId: string
  lastAt: number
  ackedAt: number
  rateFrom: { at: number; bytes: number }
  window: number
  here: StreamVersion | null
}

type FinishAttempt = (result: StreamOutcome | Error) => void

function receiveStreamPiece(transfer: LinkTransfer, attempt: LinkAttempt, piece: StreamPiece, finish: FinishAttempt) {
  if (piece.stream !== attempt.stream) return
  const { state } = transfer
  if (!attempt.here || piece.offset !== state.received || state.received + piece.bytes.length > attempt.here.size) {
    return finish(new Error('Invalid file stream piece'))
  }
  state.pieces.push(piece.bytes)
  state.buffered += piece.bytes.length
  state.received += piece.bytes.length
  attempt.lastAt = Date.now()
  state.stalled = false
  transfer.progress?.(state.received, attempt.here.size)
  transfer.notify()

  const elapsed = Date.now() - attempt.rateFrom.at
  if (elapsed >= 500) {
    attempt.window = Math.max(MIN_WINDOW, Math.min(MAX_WINDOW, Math.round((state.received - attempt.rateFrom.bytes) / elapsed * WINDOW_MS)))
    attempt.rateFrom = { at: Date.now(), bytes: state.received }
  }
  if (state.received - attempt.ackedAt >= ACK_EVERY_BYTES || state.received === attempt.here.size) {
    attempt.ackedAt = state.received
    transfer.send(`${transfer.type}.ack`, { stream: attempt.stream, received: state.received, window: attempt.window })
  }
}

function streamRefusal(error: DeviceRpcError, beforeHead: boolean): Error {
  if (/changed/i.test(error.message ?? '')) return new Error('Local file changed during read')
  if (beforeHead && OLD_SERVER_REFUSAL.test(error.message ?? '')) return serverOutdated()
  return new Error(`The machine refused the file read: ${error.message ?? error.code}`)
}

function receiveStreamMessage(transfer: LinkTransfer, attempt: LinkAttempt, message: unknown, finish: FinishAttempt) {
  const { state, type, pin } = transfer
  let said: StreamVersion | null
  try { said = streamHead(message, type, attempt.stream) } catch (error) { return finish(error as Error) }
  if (said) {
    const want = state.version ?? pin
    if ((want.size !== undefined && want.size !== said.size) || (want.etag !== undefined && want.etag !== said.etag)) {
      return finish(new Error('Local file changed during read'))
    }
    if (state.received > said.size) return finish(new Error('Invalid file stream head'))
    attempt.here = said
    attempt.lastAt = Date.now()
    if (!state.version) {
      state.version = said
      transfer.headed(said)
    }
    return
  }
  const reply = parseDeviceRpcReply(message)
  if (reply?.requestId !== attempt.requestId) return
  // A refusal comes from the machine and ends the read. A dropped link answers nothing and is retried.
  if (reply.error) return finish(streamRefusal(reply.error, attempt.here === null))
  finish(attempt.here && state.received === attempt.here.size ? 'done' : new Error('File stream ended before its size'))
}

function startStreamAttempt(transfer: LinkTransfer): Promise<StreamOutcome> {
  const { line, type, request, pin, state } = transfer
  const stream = randomUUID().replace(/-/g, '')
  const requestId = randomUUID()
  return new Promise((resolve, reject) => {
    const attempt: LinkAttempt = {
      stream, requestId, lastAt: Date.now(), ackedAt: state.received, rateFrom: { at: Date.now(), bytes: state.received },
      window: MIN_WINDOW * 4, here: null,
    }
    const stall = setInterval(() => {
      if (Date.now() - attempt.lastAt > STALL_NOTICE_MS) transfer.stuck()
      if (Date.now() - attempt.lastAt > STREAM_STALL_MS) finish('again')
    }, 1_000)
    const untap = line.links.tap(line.deviceId, {
      onData: piece => receiveStreamPiece(transfer, attempt, piece, finish),
      onMessage: message => receiveStreamMessage(transfer, attempt, message, finish),
      onClosed: () => finish('again'),
    })
    const abort = () => finish(line.signal?.reason instanceof Error ? line.signal.reason : new Error('File read aborted'))
    line.signal?.addEventListener('abort', abort, { once: true })

    function finish(result: StreamOutcome | Error) {
      clearInterval(stall)
      untap()
      line.signal?.removeEventListener('abort', abort)
      if (result !== 'done') transfer.send(`${type}.cancel`, { stream })
      if (result instanceof Error) reject(result); else resolve(result)
    }

    const sent = line.links.send(line.deviceId, { type: 'broadcast', event: 'broadcast',
      payload: createDeviceRpcRequestEnvelope(type, requestId, line.accountId, request(state.received, stream, state.version?.etag ?? pin.etag)) })
    if (!sent) finish('again')
  })
}

async function runLinkTransfer(transfer: LinkTransfer) {
  const { line, state } = transfer
  for (let attempt = 1; state.version === null || state.received < state.version.size; attempt++) {
    line.signal?.throwIfAborted()
    if (attempt > STREAM_ATTEMPTS) throw new Error('The connection to this machine kept dropping; the file could not be read. Read it again.')
    if (attempt > 1) {
      transfer.stuck()
      await new Promise(resolve => setTimeout(resolve, Math.min(16_000, 1_000 * 2 ** (attempt - 2))))
      await openLink(line.links, line.deviceId)
    }
    if (await startStreamAttempt(transfer) === 'done') break
  }
}

function streamReader(state: LinkReadState, size: () => number, wait: () => Promise<void>): FileBytes {
  return {
    size: 0,
    async dispose() {
      state.failure ??= new Error('File stream disposed')
      state.pieces.length = 0
    },
    async read(offset, length) {
      requireFileRange(size(), offset, length)
      if (offset !== state.consumed) throw new Error('A file stream is read front to back')
      while (state.buffered < length) {
        if (state.failure) throw state.failure
        if (state.finished && state.buffered < length) throw new Error('File stream ended before its size')
        await wait()
      }
      const out = new Uint8Array(length)
      for (let at = 0; at < length;) {
        const head = state.pieces[0]!, take = Math.min(head.length, length - at)
        out.set(head.subarray(0, take), at)
        at += take
        if (take === head.length) state.pieces.shift(); else state.pieces[0] = head.subarray(take)
      }
      state.buffered -= length
      state.consumed += length
      return out
    },
  }
}

/**
 * A file on another machine as one stream of raw bytes over its device link, from `from` to its end: the server pushes it
 * as fast as the line takes it, inside the window this reader acknowledges (`@@@stream-credit` in device-link-host.ts), so
 * the connection stays full the way scp keeps it. The machine says which version it streams before its first piece (its
 * head), so a read costs one round trip and no call to learn the version first; it resolves with that head. `pin` is what
 * the version must be (a later range of a version this reader has, a held file's size): another is refused ("changed").
 * A link that drops, or a stream that stalls, starts again from the bytes already here, pinned to the head's version.
 * Sequential reads only, as its consumers do.
 */
export function openLinkStream(line: StreamLine, type: string, request: StreamRequest,
  pin: StreamPin, progress?: FileContext['progress'], from = 0): Promise<LinkStream> {
  const state: LinkReadState = { pieces: [], version: null, buffered: 0, received: from, consumed: from,
    failure: null, finished: false, stalled: false }
  const size = () => state.version?.size ?? 0
  const stuck = () => { if (!state.stalled) { state.stalled = true; progress?.(state.received, size(), true) } }
  let wake: (() => void) | null = null
  const notify = () => { const w = wake; wake = null; w?.() }
  let headed: (value: StreamVersion) => void = () => undefined
  const head = new Promise<StreamVersion>((resolve) => { headed = resolve })
  const send = (type: string, payload: unknown) => line.links.send(line.deviceId, { type: 'broadcast', event: 'broadcast',
    payload: createDeviceRpcRequestEnvelope(type, randomUUID(), line.accountId, payload) })

  const ran = runLinkTransfer({ line, type, request, pin, progress, state, notify, headed, stuck, send }).then(
    () => { state.finished = true; notify() },
    (error: Error) => { state.failure = error; notify(); throw error },
  )
  const bytes = streamReader(state, size, () => new Promise<void>(resolve => { wake = resolve }))
  // Resolved by its head; a stream that fails before its head says why.
  return Promise.race([head, ran.then(() => { throw new Error('File stream ended before its head') })]).then((said) => {
    ran.catch(() => undefined)
    return { ...bytes, size: said.size, etag: said.etag }
  }, (error: unknown) => { ran.catch(() => undefined); throw error })
}
