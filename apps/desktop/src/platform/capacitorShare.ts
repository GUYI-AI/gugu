// @@@share-with-apps — 安卓壳的系统分享两个方向(product spec)。原生 GuguSharePlugin 只搬运;
// 分享进来的文件在这里读成 File 就让原生删副本,界面不认识路径。
import type { Keeping } from '../../shared/keeping'
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import type { IncomingShare, IncomingShareFailure, SaveResult, SaveStream, ShareToAppsPayload } from './types'
import { rendererLogger } from '../lib/log'
import { hostCatalog } from '../../shared/host-localization'
import { getLocaleSnapshot } from '@/i18n/runtime'
import { stageFileSource, FILE_CHUNK_BYTES, type FileHandle, type FileStageCommand } from '@gugu/core/shared/fileResolver'
import { bytesToBase64 } from '../session/shared/lib/base64'

const log = rendererLogger('mobile/share-with-apps')
const FAILURE_CODES: readonly IncomingShareFailure[] = ['tooLarge', 'refused', 'unreadable']

interface NativeIncomingFile {
  path: string
  name: string
  mimeType: string
  size: number
}

interface NativeIncomingShare {
  id: string
  text: string | null
  subject: string | null
  files: NativeIncomingFile[]
  failures: Array<{ name: string | null; code: string; detail: string }>
}

interface GuguSharePlugin {
  stage(options: Omit<FileStageCommand, 'bytes'> & { bytes?: string }): Promise<unknown>
  share(options: { text?: string; title?: string; files?: Array<{ id: string; name: string; mimeType?: string }> }): Promise<void>
  open(options: { id: string; name: string }): Promise<void>
  copyImage(options: { id: string; name: string }): Promise<void>
  save(options: { id: string; name: string; mimeType: string; albumMessage: string }): Promise<{ saved: boolean; announced?: boolean }>
  release(options: { id: string }): Promise<void>
  addListener(event: 'shareReceived', listener: (share: NativeIncomingShare) => void): Promise<PluginListenerHandle>
}

const plugin = registerPlugin<GuguSharePlugin>('GuguShare')

/** The one step to the system's own screen: what was staged is let go if the file may not be handed over any more. */
async function handOver<T>(leave: Keeping | undefined, staged: readonly string[], take: () => Promise<T>): Promise<T> {
  try { leave?.handingOver?.() } catch (error) {
    for (const id of staged) await sendStage({ op: 'abort', id })
    throw error
  }
  return take()
}

export async function shareToApps({ signal, ...payload }: ShareToAppsPayload): Promise<void> {
  const files: Array<{ id: string; name: string; mimeType?: string }> = []
  // Disposing a handle stops its download; what was staged by then is let go, and no sheet is shown.
  const drop = () => { for (const { file } of payload.files ?? []) void file.dispose() }
  signal?.addEventListener('abort', drop, { once: true })
  try {
    if (signal?.aborted) drop()
    signal?.throwIfAborted()
    for (const { file, name, mimeType } of payload.files ?? []) files.push({ id: await stage(file, name), name, mimeType })
    for (const { blob, name } of payload.blobs ?? []) files.push({ id: await stageBlob(blob, name), name, mimeType: blob.type })
    signal?.throwIfAborted()
    await handOver(payload.leave, files.map(({ id }) => id), () => plugin.share({ text: payload.text, title: payload.title, ...(files.length ? { files } : {}) }))
  } catch (error) {
    if (signal?.aborted) for (const { id } of files) await sendStage({ op: 'abort', id })
    throw error
  } finally { signal?.removeEventListener('abort', drop) }
}

const sendStage = (command: FileStageCommand) => plugin.stage(command.op === 'chunk' ? { ...command, bytes: bytesToBase64(command.bytes) } : command)
const stage = (file: FileHandle, name: string) => stageFileSource(file, name, sendStage)
export const openInApps = async (file: FileHandle, name: string, leave: Keeping): Promise<void> => {
  const id = await stage(file, name)
  await handOver(leave, [id], () => plugin.open({ id, name }))
}

/** A generated Blob in the same bounded native staging a file takes. */
const stageBlob = (blob: Blob, name: string) => stageStream(blobSource(blob), name)

async function* blobFrames(blob: Blob): AsyncIterable<Uint8Array> {
  const reader = blob.stream().getReader()
  try { for (;;) { const part = await reader.read(); if (part.done) break; for (let i = 0; i < part.value.length; i += FILE_CHUNK_BYTES) yield part.value.subarray(i, i + FILE_CHUNK_BYTES) } }
  finally { await reader.cancel() }
}
const blobSource = (blob: Blob): SaveStream => ({ size: blob.size, contentType: blob.type, stream: () => blobFrames(blob) })
const stageStream = (source: SaveStream, name: string) => stageFileSource(
  { revision: { size_bytes: source.size, content_type: source.contentType }, stream: source.stream, dispose: async () => {} }, name, sendStage)

/** The picture to the Android clipboard: staged like any handover, then copied natively. */
export const copyImage = async (png: Blob): Promise<void> => plugin.copyImage({ id: await stageBlob(png, 'image.png'), name: 'image.png' })

/**
 * Bytes staged frame by frame as they arrive, then the native save: pictures and videos into the photo album, other files
 * through the system save picker. No more than a few frames are ever in this page's memory. Android says "saved to the
 * album" itself (`announced`).
 *
 * `signal` abandons the save for as long as it is staged: what was staged is let go and nothing is written. `handedOver` says
 * that time is over: the native save has it, and the system's own screen is where it is cancelled.
 */
export async function saveStreamToDevice(source: SaveStream, name: string, leave: Keeping, signal?: AbortSignal, handedOver?: () => void): Promise<SaveResult> {
  const albumMessage = hostCatalog(getLocaleSnapshot().resolvedLocale).album.saved
  async function* untilAbandoned() {
    for await (const bytes of source.stream()) { signal?.throwIfAborted(); yield bytes }
  }
  const id = await stageStream({ ...source, stream: untilAbandoned }, name)
  if (signal?.aborted) {
    await sendStage({ op: 'abort', id })
    signal.throwIfAborted()
  }
  return handOver(leave, [id], () => {
    handedOver?.()
    return plugin.save({ id, name, mimeType: source.contentType, albumMessage })
  })
}

export const saveToDevice = (blob: Blob, name: string, leave: Keeping, signal?: AbortSignal, handedOver?: () => void): Promise<SaveResult> =>
  saveStreamToDevice(blobSource(blob), name, leave, signal, handedOver)

/** 浏览器分享网页常给「标题 + 链接」两段(EXTRA_SUBJECT / EXTRA_TEXT);标题已在正文里就不重复。 */
function incomingShareText(subject: string | null, text: string | null): string | null {
  const body = text?.trim() ?? ''
  const title = subject?.trim() ?? ''
  if (!title) return body || null
  if (!body) return title
  return body.includes(title) ? body : `${title}\n${body}`
}

async function readIncomingFile(file: NativeIncomingFile): Promise<File> {
  const response = await fetch(Capacitor.convertFileSrc(file.path))
  if (!response.ok) throw new Error(`HTTP ${response.status} reading ${file.name}`)
  const blob = await response.blob()
  return new File([blob], file.name, { type: file.mimeType || blob.type })
}

async function toIncomingShare(native: NativeIncomingShare): Promise<IncomingShare> {
  const files: File[] = []
  const failures: IncomingShare['failures'] = []
  for (const failure of native.failures) {
    log.warn({ name: failure.name, code: failure.code, detail: failure.detail }, 'incoming share file not accepted')
    const code = FAILURE_CODES.find((known) => known === failure.code) ?? 'unreadable'
    failures.push({ name: failure.name, reason: code })
  }
  for (const file of native.files) {
    try {
      files.push(await readIncomingFile(file))
    } catch (error) {
      log.warn({ name: file.name, detail: error instanceof Error ? error.message : String(error) }, 'incoming share copy unreadable')
      failures.push({ name: file.name, reason: 'unreadable' })
    }
  }
  // 字节已经在 File 里了,缓存里的副本立刻删;删不掉也不影响这次分享,原生下次启动按一天清。
  await plugin.release({ id: native.id }).catch((error: unknown) => {
    log.warn({ detail: error instanceof Error ? error.message : String(error) }, 'could not release incoming share copies')
  })
  return { text: incomingShareText(native.subject, native.text), files, failures }
}

export function subscribeIncomingShares(listener: (share: IncomingShare) => void): () => void {
  let active = true
  let handle: PluginListenerHandle | null = null
  // 读文件是异步的:一份大视频还在读、又来一份文字时,先读完的不一定是后来的那份。以最后到的那份为准。
  let latest = 0
  void plugin.addListener('shareReceived', (native) => {
    const seq = ++latest
    void toIncomingShare(native).then((share) => { if (active && seq === latest) listener(share) })
  }).then((registered) => {
    handle = registered
    if (!active) void registered.remove()
  })
  return () => {
    if (!active) return
    active = false
    if (handle) void handle.remove()
  }
}
