import { DeviceRpcChannelError, DeviceRpcTimeoutError } from '@gugu/core/cloud/deviceRpcRequester'
import { openedFilePath, openedOutputLook, type OpenedOutput } from '@gugu/session-chat-ui/opened-outputs'
import {
  OPENED_FILE_MAX_BYTES,
  REMOTE_WORKSPACE_CHUNK_BYTES,
  type SessionpageOpenedFileChunk,
  type SessionpageOpenedFileReadRequest,
} from '@gugu/session-core/session-record/contract'
import { base64ToBytes } from '@shared/lib/base64'
import { classifyDocumentPreview, type DocumentPreviewKind } from '@/components/chat/documentPreview'
import { mimeTypeFromName } from '@gugu/core/shared/imageMime.mjs'
import { isTransientNetworkError } from '@gugu/core/shared/networkError'
import type { SaveStream } from '@/platform/types'

/**
 * 手机上点开一张附件卡(#7193)怎么开 —— 纯逻辑,单测钉。
 *
 *   网页      → 交给手机浏览器;
 *   那台电脑自己的网页(localhost、内网) → 手机够不着,卡上如实说,❌ 点开一个必然打不开的地址;
 *   文件(path 或 file:// 打开的)→ 从那台电脑现读(与时间线同一条线,不经云),图走看图器,文档走 App 现成的预览。
 */
type PhoneOpenPlan =
  | { kind: 'browser'; url: string }
  | { kind: 'machine-only' }
  | { kind: 'file'; path: string; name: string; mimeType: string; view: 'image' | DocumentPreviewKind }

export function phoneOpenPlan(output: OpenedOutput): PhoneOpenPlan {
  const path = openedFilePath(output)
  const look = openedOutputLook(output)
  if (!path) {
    if (output.kind !== 'page') throw new Error('an opened file without a path')
    return look.machineOnly ? { kind: 'machine-only' } : { kind: 'browser', url: output.url }
  }
  // 文件名说它是什么只查 imageMime 那一张表;能不能当图画也用它的判据(heic/tiff 是图但手机画不了,走预览)。
  const mimeType = mimeTypeFromName(look.name) ?? ''
  return { kind: 'file', path, name: look.name, mimeType, view: classifyDocumentPreview({ fileName: look.name, mimeType }) }
}

/** 读的过程中文件被改了(几段的 etag 对不上):拼出来的是两个版本的混合,❌ 当成一份交出去。 */
export class OpenedFileChangedError extends Error {
  readonly code = 'file_changed'
  constructor() {
    super('the file changed while it was being read')
    this.name = 'OpenedFileChangedError'
  }
}

function transientReadFailure(error: unknown): boolean {
  const failure = (error as { name?: string; code?: string; status?: number } | null | undefined) ?? {}
  if (failure.name === 'AbortError') return false
  if (typeof failure.status === 'number') return failure.status === 408 || failure.status === 429 || failure.status >= 500 && failure.status < 600
  // App calls keep their public `unavailable` code for old hosts/offline states too. Only an actual
  // transport cause is recoverable; replaying this read must not turn an old host or auth refusal into a wait.
  const transport = error instanceof Error && failure.code === 'unavailable' ? error.cause : error
  return transport instanceof DeviceRpcTimeoutError || transport instanceof DeviceRpcChannelError
    && ['rejoined', 'closed', 'unreachable', 'timeout'].includes(transport.reason)
    || ['unreachable', 'timeout', 'host_restarted', 'channel_resubscribed'].includes(failure.code ?? '')
    || failure.name === 'TimeoutError' || isTransientNetworkError(error)
    || error instanceof TypeError && /failed to fetch|load failed/i.test(error.message)
}

function waitForReadRetry(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); signal?.removeEventListener('abort', aborted); reject(signal?.reason) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve() }, ms)
    signal?.addEventListener('abort', aborted, { once: true })
  })
}

/** Only replay a read-only interrupted chunk; never replay a save or restart verified progress. */
async function readDownloadChunk(read: () => Promise<SessionpageOpenedFileChunk>, signal?: AbortSignal): Promise<SessionpageOpenedFileChunk> {
  // Counted from the first failure: a phone left in the background comes back to a request that died long after it was sent.
  let deadline: number | undefined
  let delay = 500
  for (;;) {
    signal?.throwIfAborted()
    try { return await read() } catch (error) {
      signal?.throwIfAborted()
      const remaining = (deadline ??= Date.now() + 90_000) - Date.now()
      if (!transientReadFailure(error) || remaining <= 0) throw error
      await waitForReadRetry(Math.min(delay, remaining), signal)
      delay = Math.min(delay * 2, 10_000)
    }
  }
}

/** As long as the chunks on the line at once may take to come through: the machine's link waits behind them. */
const LINE_BUDGET_MS = 1_000
const MOST_AHEAD = 4

interface OpenedFileRead {
  read: (request: SessionpageOpenedFileReadRequest) => Promise<SessionpageOpenedFileChunk>
  conversationId: string
  path: string
  signal?: AbortSignal
  /** Read-only previews and downloads may resume the interrupted chunk after a transient native/RPC failure. */
  retryTransient?: boolean
}

/**
 * The file's chunks in order, each with the whole file's size. Each chunk is a round trip to its machine, so after the first
 * several are asked at a time (as many as its speed brings through in LINE_BUDGET_MS); no more than those are held here.
 */
async function* openedFileChunks({ read, conversationId, path, signal, retryTransient = false }: OpenedFileRead): AsyncGenerator<{ bytes: Uint8Array; size: number }, void> {
  const ask = async (offset: number, length: number) => {
    signal?.throwIfAborted()
    const request = { conversationId, path, offset, length }
    const chunk = await (retryTransient ? readDownloadChunk(() => read(request), signal) : read(request))
    signal?.throwIfAborted()
    return { ...chunk, bytes: base64ToBytes(chunk.data) }
  }
  const asked = Date.now()
  const first = await ask(0, REMOTE_WORKSPACE_CHUNK_BYTES)
  const { size, etag } = first
  const step = first.bytes.length
  // 没读满却读不出东西:文件在两段之间变短了 —— 同样是读的时候被改了。
  if (step === 0 && size > 0) throw new OpenedFileChangedError()
  yield { bytes: first.bytes, size }
  const ahead = Math.max(1, Math.min(MOST_AHEAD, Math.floor(step / Math.max(1, Date.now() - asked) * LINE_BUDGET_MS / REMOTE_WORKSPACE_CHUNK_BYTES)))
  const flying: Array<{ offset: number; answer: ReturnType<typeof ask> }> = []
  for (let next = step; next < size || flying.length > 0;) {
    signal?.throwIfAborted()
    for (; next < size && flying.length < ahead; next += step) {
      const answer = ask(next, step)
      // Heard when its turn comes; one that fails behind an earlier failure is nobody's.
      answer.catch(() => undefined)
      flying.push({ offset: next, answer })
    }
    const { offset, answer } = flying.shift()!
    const chunk = await answer
    if (chunk.etag !== etag || chunk.bytes.length !== Math.min(step, size - offset)) throw new OpenedFileChangedError()
    yield { bytes: chunk.bytes, size }
  }
}

/** More than a phone previews: it is downloaded instead. */
export class OpenedFileTooLargeError extends Error {
  constructor(readonly size: number) {
    super('the file exceeds the phone preview limit')
    this.name = 'OpenedFileTooLargeError'
  }
}

/** 整份读下来(预览用):按块问那台机器,直到读满它报的大小。 */
export async function readWholeOpenedFile({ onProgress, ...request }: OpenedFileRead & {
  /** 每读到一块报一次:已读字节、总大小(大文件经转发通道每秒只走零点几 MB,等的时候要看得到在动)。 */
  onProgress?: (read: number, size: number) => void
}): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = []
  let offset = 0
  for await (const { bytes, size } of openedFileChunks(request)) {
    if (size > OPENED_FILE_MAX_BYTES) throw new OpenedFileTooLargeError(size)
    parts.push(bytes)
    offset += bytes.length
    onProgress?.(offset, size)
  }
  const whole = new Uint8Array(offset)
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}

/** The file for a save that writes each part to disk as it arrives: any size. Its size is known from the first part. */
export async function openedFileSource({ onProgress, contentType, ...request }: OpenedFileRead & {
  contentType: string
  onProgress?: (read: number, size: number) => void
}): Promise<SaveStream> {
  const chunks = openedFileChunks(request)
  const first = (await chunks.next()).value!
  const { size } = first
  return {
    size,
    contentType,
    async *stream() {
      let read = 0
      for (let part: { bytes: Uint8Array } | void = first; part; part = (await chunks.next()).value) {
        if (part.bytes.length === 0) continue
        yield part.bytes
        read += part.bytes.length
        onProgress?.(read, size)
      }
    },
  }
}

/** Above this an opened image's card keeps its icon: its whole file would be read for a 136 px tile. */
export const OUTPUT_THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024

/**
 * The thumbnail of an image card (`readOutputImage`): the file read where the session keeps it, by the same read the phone
 * opens the card with. That read only gives files the session's machine recorded as opened (`readOpenedFile`), wherever
 * they are, so a picture saved outside the working copy shows too. Larger than OUTPUT_THUMBNAIL_MAX_BYTES → null (icon).
 */
export async function readOpenedImageThumbnail(
  read: (request: SessionpageOpenedFileReadRequest) => Promise<SessionpageOpenedFileChunk>,
  conversationId: string,
  path: string,
): Promise<Blob | null> {
  const tooLarge = new AbortController()
  try {
    const bytes = await readWholeOpenedFile({
      read, conversationId, path, signal: tooLarge.signal,
      onProgress: (_, size) => { if (size > OUTPUT_THUMBNAIL_MAX_BYTES) tooLarge.abort() },
    })
    return new Blob([bytes], { type: mimeTypeFromName(path) ?? 'application/octet-stream' })
  } catch (error) {
    if (tooLarge.signal.aborted) return null
    throw error
  }
}
