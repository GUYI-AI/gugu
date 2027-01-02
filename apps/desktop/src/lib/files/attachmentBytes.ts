import { currentInteractionPolicy } from '@/lib/interactionPolicy'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { sessionFileVideo } from './sessionFileVideo'
import { videoFrame } from './video'
import { IMAGE_PREVIEW } from '../../../shared/image-preview'
import { FileReadRevokedError, MissingFileObjectError, revisionSha, shownFileBlob, requireFileRevision, type FileHandle, type FileMetadata, type FileProgress, type FileRevision } from '@gugu/core/shared/fileResolver'
import { attachmentFileRef, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { transferBudgetText } from './transferBudgetText'
import { resolveFile, fileReader, fileReadSignal, attachmentCache, attachmentCacheOrigin, matchAttachment, putAttachment, knownFileRecord, forgetFileRecord, nativeDownload, fileMetadata, mainKeepsFiles, tellFileSaved } from '../fileAccess'
import { fullKey, hasLocalAttachmentCopy, keptAttachmentCopy, localAttachmentCopy, localAttachmentUrl } from '../attachmentLocalCopies'
import { onAccountChange, replica } from '../replica'
import { unreadableHolder, type UnreadableHolder } from '../fileHost'
import { platform } from '../../platform'
import { openImageViewer, registerFullImage, type ImageViewerItem, type Size } from '../imageViewer'
import type { ViewBox, ViewedImage } from '@/session/shared/extensions/app-runtime-protocol'
import { rendererLogger } from '../log'
import { withHandoverNotice } from '../handover'
import { saveWithFeedback } from './saveFeedback'
import { i18n } from '@/i18n'
import { retainSentPreview, sentFileCopy, sentFileOf, sentFilePreview, THUMB_GC_MS } from '../sentFileCopies'
import { resumingCopy } from '../attachmentUploads'
import { useAttachmentChange } from '../attachmentChanges'
import { sessionFileReader } from '../sessionFileReaders'
import { createImageRead } from '../imageRead'
import { MAX_STICKER_BYTES } from '../stickers/stickerLimits'

const log = rendererLogger('attachment-bytes')

/** The reader a source names (an agent's own send in its task timeline), else the signed-in person. */
const readerOf = (source: AttachmentSource) => fileReader(source.kind === 'message' ? source.as : null)

/**
 * `showFirst`: the bytes before the read acknowledgement, for a reader that can take them down. `progress`: how far they have
 * come. `lastKnown`: the revision the caller already holds (the resolver's).
 */
export async function resolveAttachment(source: AttachmentSource, { exactStickerSha, ...options }: {
  showFirst?: true; progress?: FileProgress; lastKnown?: FileRevision; exactStickerSha?: string
} = {}) {
  const ref = attachmentFileRef(source)
  const file = ref ? await resolveFile(ref, readerOf(source), { signal: fileReadSignal(), ...options }) : { status: 'gone' as const, sha256: null }
  if (file.status === 'ready') {
    if (exactStickerSha && (exactStickerSha !== file.revision.sha256 || file.revision.size_bytes > MAX_STICKER_BYTES)) {
      await file.dispose()
      return { status: 'missing' as const, sha256: null }
    }
    void rememberFile(source, file.revision)
  }
  // Refused this reader (gone, expired), a card with nothing known as well: what was known of it is forgotten.
  else if (ref && (file.status === 'gone' || file.status === 'denied' || file.status === 'expired')) await forgetFile(source).catch((error: unknown) => log.warn({ error }, 'refused file not forgotten'))
  return file
}

/**
 * @@@local-first - What a source's bytes are (a message's file, an attachment, a chat-folder file) is its message's to say,
 * or what this account read of it here before: on the desktop main's record (`knownFileRecord`, a chat-folder file read
 * or sent here), elsewhere learned from its last resolve and remembered beside the bytes, in this account's Cache Storage.
 * Opening it again shows those bytes on this machine (this run's preview read, this machine's disk, the kept copy) without
 * waiting for the server, which is asked once behind them whether the sha still stands (the resolver's `lastKnown`). Only
 * bytes that are not here are authorized and fetched. A refusal (withdrawn, gone, its content moved on) takes shown bytes
 * down and forgets what was known, so the next opening reads the file as it is. Offline or a timeout leaves them.
 */
const recordKey = (accountId: string, sourceKey: string) => `${attachmentCacheOrigin}/account/${encodeURIComponent(accountId)}/source/${encodeURIComponent(sourceKey)}`
const records = new Map<string, FileRevision>()
onAccountChange(() => records.clear())
function recordKeysOf(source: AttachmentSource, revision?: FileRevision): string[] {
  const keys = [sourceKeyOf(source)]
  if (revision?.item_id) keys.push(sourceKeyOf({ kind: 'item', itemId: revision.item_id }))
  return [...new Set(keys)]
}
/** A source read through the resolver: one with a file reference. */
const resolvedSource = (source: AttachmentSource) => source.kind === 'item' || source.kind === 'message' || source.kind === 'attachment'
/** In memory from its resolve (a preview opened during the read joins it); beside the bytes (`persist`) once they are here. */
async function rememberFile(source: AttachmentSource, revision: FileRevision, persist = false) {
  if (mainKeepsFiles || !resolvedSource(source) || !revision.sha256) return
  const accountId = fileReader().accountId
  for (const sourceKey of recordKeysOf(source, revision)) {
    const key = recordKey(accountId, sourceKey)
    records.set(key, revision)
    if (persist) await putAttachment(key, new Blob([JSON.stringify(revision)], { type: 'application/json' }))
  }
}
/**
 * Refused this reader, or its content moved on: what was known no longer opens from this machine's bytes. On the desktop
 * main records only chat-folder files (`knownFileRecord`), so a source naming no item has nothing there to forget.
 */
async function forgetFile(source: AttachmentSource, revision?: FileRevision) {
  const itemId = revision?.item_id ?? (source.kind === 'item' ? source.itemId : null)
  if (mainKeepsFiles) { if (itemId) await forgetFileRecord(itemId); return }
  const cache = await attachmentCache()
  for (const sourceKey of recordKeysOf(source, revision)) {
    const key = recordKey(fileReader().accountId, sourceKey)
    records.delete(key)
    await cache.delete(key)
  }
}
async function knownFile(source: AttachmentSource): Promise<FileRevision | null> {
  if (mainKeepsFiles) return source.kind === 'item' ? knownFileRecord(source.itemId) : null
  if (!resolvedSource(source)) return null
  const key = recordKey(fileReader().accountId, sourceKeyOf(source))
  const remembered = records.get(key)
  if (remembered) return remembered
  const hit = await matchAttachment(key)
  if (!hit) return null
  try {
    const revision = JSON.parse(await (await hit.blob()).text()) as FileRevision
    requireFileRevision(revision)
    if (!revision.sha256) return null
    records.set(key, revision)
    return revision
  } catch (error) { log.warn({ error }, 'remembered file unreadable'); return null }
}
export async function attachmentMetadata(source: AttachmentSource): Promise<FileMetadata> {
  if (source.kind === 'session-file') return { status: 'ready', revision: sessionFileRevision(source, '', 0) }
  const file = await resolveAttachment(source)
  if (file.status !== 'ready') return file
  await file.dispose(); return { status: 'ready', revision: file.revision }
}

async function attachmentPreview(source: AttachmentSource, metadata?: FileMetadata) {
  const ref = attachmentFileRef(source)
  return ref ? resolveFile(ref, readerOf(source), { purpose: 'preview', metadata, signal: fileReadSignal() }) : { status: 'gone' as const, sha256: null }
}

/**
 * Where a <video> reads a file in ranges: this machine's copy, else the object store's signed link (renewable); ❌ read
 * whole. Null: its bytes are kept only where they are read whole (another machine). The caller releases it.
 */
export async function videoAddress(source: AttachmentSource): Promise<{
  videoUrl: string; expiresAt: number; renew?: () => Promise<{ videoUrl: string; expiresAt: number }>; release: () => Promise<void>
} | null> {
  const preview = await attachmentPreview(source)
  if (preview.status !== 'ready') throw new Error(preview.status)
  const here = await localAttachmentUrl(preview.revision.sha256, preview.revision.content_type).catch(async (error: unknown) => { await preview.dispose(); throw error })
  if (here) {
    await preview.dispose()
    return { videoUrl: here.url, expiresAt: Infinity, release: here.release }
  }
  if (preview.revision.source === 'managed-object') {
    const renew = async () => {
      const content = await preview.content()
      if (content instanceof Blob) throw new Error('Expected a video link')
      return { videoUrl: content.url, expiresAt: content.expiresAt }
    }
    try { return { ...await renew(), renew, release: preview.dispose } } catch (error) { await preview.dispose(); throw error }
  }
  await preview.dispose()
  return null
}
async function sessionFileBytes(source: Extract<AttachmentSource, { kind: 'session-file' }>): Promise<AttachmentBytes> {
  const read = sessionFileReader(source.sessionId)
  if (!read) throw new Error('This file is kept in its task on another view; open it from that task')
  const blob = await read.whole(source.path)
  return { status: 'ready', blob, link: sessionFileRevision(source, blob.type, blob.size) }
}
function sessionFileRevision(source: Extract<AttachmentSource, { kind: 'session-file' }>, contentType: string, size: number): FileRevision {
  return { source: 'local', file_name: source.path.split(/[\\/]/).at(-1) ?? '', content_type: contentType, size_bytes: size, sha256: source.sha256 }
}
export type AttachmentVariant = 'full' | 'thumb'

/** 一个附件来源的身份(effect 的依赖):每次渲染重新解析出来的对象不同,身份相同。 */
export function sourceKeyOf(source: AttachmentSource): string {
  return source.kind === 'url' ? `url:${source.url}` : source.kind === 'item' ? `item:${source.itemId}` : source.kind === 'message' ? `msg:${source.messageId}${source.as ? `:as:${source.as}` : ''}` : source.kind === 'attachment' ? `attachment:${source.attachmentId}` : source.kind === 'session-file' ? `session-file:${JSON.stringify([source.sessionId, source.path, source.sha256])}` : 'gone'
}

/** `acknowledged`: only for 'shown' — the bytes came before the server acknowledged the read; rejecting means take them down. */
/** `pending`: its message declared it and its sender's upload is still on its way; `unsent`: that upload did not complete. */
/** `expired` with `thumb`: a thumbnail read of an image whose original expired, its sender's preview. */
type AttachmentBytes = { status: 'ready'; blob: Blob; link: FileRevision; acknowledged?: Promise<void> } | { status: 'gone' | 'denied' | 'missing' | 'pending' | 'unsent' } | { status: 'expired'; thumb?: Blob }
type ReadBytes = Exclude<AttachmentBytes, { status: 'unsent' }> | { status: 'failed' }

/** Thumbnails only display; original blobs are created exclusively from a fully verified file handle. */
/** `progress`: how far the original's bytes have come, while they are read (the file preview's bar). */
export async function attachmentBytes(source: AttachmentSource, variant: AttachmentVariant | 'shown' = 'full', onLink?: (link: FileRevision) => void, metadata?: FileMetadata, progress?: FileProgress): Promise<AttachmentBytes> {
  try { const bytes = await readAttachmentBytes(source, variant, onLink, metadata, progress); return bytes.status === 'failed' ? { status: 'unsent' } : bytes }
  catch (error) { if (error instanceof MissingFileObjectError) return { status: 'missing' }; throw error }
}

async function readAttachmentBytes(source: AttachmentSource, variant: AttachmentVariant | 'shown', onLink?: (link: FileRevision) => void, metadata?: FileMetadata, progress?: FileProgress, exactSha?: string): Promise<ReadBytes> {
  if (source.kind === 'session-file') return sessionFileBytes(source)
  if (variant === 'thumb') return readAttachmentThumbnail(source, metadata, onLink)
  // @@@local-first: bytes already known are shown without waiting for the server; only what is not here is authorized and
  // fetched.
  const signal = variant === 'shown' ? fileReadSignal() : undefined
  const known = metadata?.status === 'ready' ? metadata.revision : await knownFile(source)
  const here = known ? await (joinShown(known, signal, progress, onLink) ?? keptBytes(known)) : null
  signal?.throwIfAborted()
  if (here) {
    if (source.kind === 'item') confirmKnownFile(source, known!)
    return here
  }
  // Keep reports with this attempt. A disposed handle can still speak after a retry of the same bytes.
  const reports: ShownProgress | undefined = signal ? { signal, listeners: new Set(progress ? [progress] : []) } : undefined
  const told: FileProgress | undefined = reports ? (...at) => {
    if (reports.signal.aborted) return
    reports.latest = at
    reports.listeners.forEach(listener => listener(...at))
  } : progress
  const file = await resolveAttachment(source, { exactStickerSha: exactSha, ...(variant === 'shown' ? { showFirst: true as const } : {}), ...(told ? { progress: told } : {}), ...(known ? { lastKnown: known } : {}) })
  if (file.status !== 'ready') return file
  return readResolvedBytes(source, file, reports, progress, onLink)
}

/** Join a preview if possible. Only the owner keeps its handle open to read the file. */
async function readResolvedBytes(source: AttachmentSource, file: FileHandle, reports?: ShownProgress, progress?: FileProgress, onLink?: (link: FileRevision) => void): Promise<ReadBytes> {
  const signal = reports?.signal
  const key = file.revision.sha256 === null ? null : fullKey(file.reader.accountId, file.revision.sha256)
  let opening = false
  try {
    signal?.throwIfAborted()
    onLink?.(file.revision)
    // Another preview can start during either lookup. No await between the last miss and holdShown.
    const found = joinShown(file.revision, signal, progress) ?? await keptBytes(file.revision) ?? joinShown(file.revision, signal, progress)
    if (found) {
      reports?.listeners.clear()
      const bytes = await found
      signal?.throwIfAborted()
      await rememberFile(source, file.revision, true).catch((error: unknown) => log.warn({ error }, 'file not remembered'))
      return bytes
    }
    signal?.throwIfAborted()
    opening = true
  } finally { if (!opening) await file.dispose() }
  // Bytes can display before acknowledgement. Only accepted reads are kept on the web, where there is no desktop main.
  const read = shownFileBlob(file).then(({ blob, acknowledged }) => ({
    blob,
    acknowledged: acknowledged.then(async () => {
      if (!key || mainKeepsFiles) return
      try {
        await putAttachment(key, blob)
        await rememberFile(source, file.revision, true)
      } catch (error) { log.warn({ error }, 'authorized copy not kept') }
    }, async (error: unknown) => {
      if (error instanceof FileReadRevokedError || error instanceof MissingFileObjectError) {
        await Promise.all([key && (await attachmentCache()).delete(key), error instanceof FileReadRevokedError && forgetFile(source, file.revision)])
          .catch((forgetting: unknown) => log.warn({ error: forgetting }, 'refused file not forgotten'))
      }
      throw error
    }),
  }))
  if (key && reports) holdShown(key, read, reports)
  const { blob, acknowledged } = await read
  if (reports) return { status: 'ready', blob, link: file.revision, acknowledged }
  void acknowledged.catch(() => undefined)
  return { status: 'ready', blob, link: file.revision }
}

/**
 * A folder file is written over: bytes shown from what was known of it are checked behind them, by its sha now. Moved on,
 * what was known is forgotten, so the next opening reads the file as it is.
 */
function confirmKnownFile(source: Extract<AttachmentSource, { kind: 'item' }>, known: FileRevision): void {
  void resolveAttachment(source).then(async (file) => {
    if (file.status !== 'ready') return
    await file.dispose()
    if (file.revision.sha256 !== known.sha256) await forgetFile(source, file.revision)
  }).catch((error: unknown) => log.warn({ error }, 'known file not confirmed'))
}

async function readAttachmentThumbnail(source: AttachmentSource, metadata?: FileMetadata, onLink?: (link: FileRevision) => void): Promise<ReadBytes> {
  // A full copy already on this device (sent from here, or opened before) is the thumbnail: no signing, no download.
  const sent = sentFilePreview(source, undefined, revisionSha(metadata))
  if (metadata?.status === 'ready') {
    const local = sent?.file ?? await localAttachmentCopy(metadata.revision.sha256, metadata.revision.content_type)
    if (local) return { status: 'ready', blob: local, link: metadata.revision }
  }
  const preview = await attachmentPreview(source, metadata)
  if (preview.status === 'expired') return preview.content ? { status: 'expired', thumb: await preview.content() } : { status: 'expired' }
  if (preview.status !== 'ready') return preview
  try {
    onLink?.(preview.revision)
    const blob = (sent ?? sentFilePreview(source, undefined, preview.revision.sha256))?.file ?? await preview.content()
    if (!(blob instanceof Blob)) throw new Error('Expected an image preview')
    return { status: 'ready', blob, link: preview.revision }
  } finally { await preview.dispose() }
}

const jpeg = (frame: HTMLCanvasElement | OffscreenCanvas) => new Promise<Blob | null>(resolve => {
  if ('convertToBlob' in frame) void frame.convertToBlob({ type: 'image/jpeg', quality: 0.85 }).then(resolve, () => resolve(null))
  else frame.toBlob(resolve, 'image/jpeg', 0.85)
})

/**
 * The picture a video is shown by: drawn from the bytes this device already has (sent from here, or played before), else
 * from the parts of a session's file its frame needs, else the frame its sender uploaded with it. Never a download of the
 * video. Null, or a failure: it has no picture to show here.
 */
export async function videoPosterBytes(source: AttachmentSource, metadata?: FileMetadata): Promise<Blob | null> {
  const ready = metadata?.status === 'ready' ? metadata.revision : undefined
  const local = sentFilePreview(source, undefined, revisionSha(metadata))?.file ?? (ready ? await localAttachmentCopy(ready.sha256, ready.content_type) : null)
  if (local) return jpeg(await videoFrame(local, IMAGE_PREVIEW.max))
  if (source.kind === 'session-file') {
    const reader = sessionFileReader(source.sessionId)
    return reader ? jpeg(await videoFrame(await sessionFileVideo(reader.chunk, source.path), IMAGE_PREVIEW.max)) : null
  }
  const preview = await attachmentPreview(source, metadata)
  if (preview.status !== 'ready') return null
  try { return await preview.stored() }
  finally { await preview.dispose() }
}

/** One synchronous lookup: a miss allows the caller to publish its own read in the same turn. */
function joinShown(revision: FileRevision, signal: AbortSignal | undefined, progress?: FileProgress, onLink?: (link: FileRevision) => void) {
  signal?.throwIfAborted()
  if (!signal || !revision.sha256) return
  const key = fullKey(fileReader().accountId, revision.sha256)
  const held = shownReads.get(key)
  if (!held || held.reports?.signal.aborted) return
  const reports = held.reports
  if (reports) {
    onLink?.(revision)
    if (progress) {
      if (reports.latest) progress(...reports.latest)
      reports.listeners.add(progress)
    }
  }
  return held.read.then(({ blob, acknowledged }) => {
    if (shownReads.get(key) === held) touchShown(key)
    return { status: 'ready' as const, blob, link: revision, acknowledged }
  })
}

async function keptBytes(revision: FileRevision): Promise<ReadBytes | null> {
  if (!revision.sha256) return null
  const blob = await keptAttachmentCopy(revision.sha256, revision.content_type)
  return blob ? { status: 'ready', blob, link: revision } : null
}

/**
 * A preview's bytes of a file, by account and sha: a preview of those bytes mounted
 * again (its group left and come back to, its tab out of the retained window) shows them without moving or hashing 10 MB
 * again, and one mounted while they are on their way joins that read and its progress — ❌ a second read from the start.
 * At most SHOWN_KEEP_BYTES are kept, least recently opened dropped first (Cache Storage still has them); a read that fails,
 * or whose acknowledgement does, is dropped.
 */
export const SHOWN_KEEP_BYTES = 32 * 1024 ** 2
type ShownRead = { blob: Blob; acknowledged: Promise<void> }
type ShownProgress = { signal: AbortSignal; listeners: Set<FileProgress>; latest?: Parameters<FileProgress> }
type ShownEntry = { read: Promise<ShownRead>; reports?: ShownProgress; size?: number }
const shownReads = new Map<string, ShownEntry>()

// An already authorized viewer may get the very same immutable Blob and acknowledgement again.
// Keep just the latest decoding, weakly tied to those bytes. Allow at most two UTF-16 bytes per input byte.
let lastText = new WeakMap<Blob, { acknowledged: Promise<void>; text: Promise<string> }>()
export function previewText(blob: Blob, acknowledged?: Promise<void>): Promise<string> {
  if (!acknowledged || blob.size * 2 > SHOWN_KEEP_BYTES) return blob.text()
  const prior = lastText.get(blob)
  if (prior?.acknowledged === acknowledged) return prior.text
  const text = blob.text()
  const current = new WeakMap([[blob, { acknowledged, text }]])
  lastText = current
  const forget = () => { if (lastText === current) lastText = new WeakMap() }
  void text.catch(forget)
  void acknowledged.catch(forget)
  return text
}

onAccountChange(() => {
  for (const entry of shownReads.values()) entry.reports?.listeners.clear()
  shownReads.clear()
  lastText = new WeakMap()
})
function holdShown(key: string, read: Promise<ShownRead>, reports: ShownProgress) {
  const entry: ShownEntry = { read, reports }
  shownReads.set(key, entry)
  const drop = () => { if (shownReads.get(key) === entry) shownReads.delete(key) }
  const finish = () => { reports.listeners.clear(); delete entry.reports }
  read.then(({ blob, acknowledged }) => {
    finish()
    acknowledged.catch(drop)
    if (shownReads.get(key) !== entry) return
    entry.size = blob.size
    touchShown(key)
  }, () => { finish(); drop() })
}
/** The most recently opened last; past SHOWN_KEEP_BYTES the oldest read ones go (a read on its way stays). */
function touchShown(key: string) {
  const entry = shownReads.get(key)
  if (!entry) return
  shownReads.delete(key)
  shownReads.set(key, entry)
  let total = 0
  for (const { size } of shownReads.values()) total += size ?? 0
  for (const [held, { size }] of shownReads) {
    if (total <= SHOWN_KEEP_BYTES) break
    if (size === undefined) continue
    shownReads.delete(held)
    total -= size
  }
}

export type AttachmentView =
  /** link:签好了、字节还在路上(气泡按宽高先留位置)。 */
  | { status: 'loading'; link?: FileRevision }
  /** No link: the sending row's own local preview. */
  /** arrived: the bytes came while the bubble was waiting for its sender's upload (it fades them in). */
  /** kept: read earlier in this run, so it is painted with the frame that mounts it. */
  | { status: 'ready'; objectUrl: string; link?: FileRevision; arrived?: true; kept?: true }
  | { status: 'gone' }
  /** The file stands, but its message did not reach this reader (a whisper to others). */
  | { status: 'denied' }
  /** objectUrl: its preview, which outlived the original. */
  | { status: 'expired'; objectUrl?: string }
  | { status: 'missing' }
  | { status: 'failed'; holder: UnreadableHolder | null; why?: string }
  /** Its sender's upload is still on its way (the bubble keeps looking); unsent: it did not complete. */
  | { status: 'pending' }
  | { status: 'unsent' }

/** 内容不会变的来源:一条消息 / 一个附件 / 任务里交出的文件(群文件夹的文件会被改写)。 */
const immutableSource = (source: AttachmentSource) => source.kind === 'message' || source.kind === 'attachment' || source.kind === 'session-file'

/**
 * 缩略图按来源记在读模型里(只在本次运行的内存里,不进快照)。本地缓存(Cache Storage)按内容哈希存,优先使用消息带的文件元数据;旧行才需要先问 file-resolve:
 * 不记的话,每次重新挂载(切会话回来、120 行窗口换回来)都先等一个网络来回(实测 0.9–1.4 s 空占位)才画得出本地已有的图。
 * 内容不会变的读(不可变来源,或键里带着内容的 sha)在本次运行里不再重读:不可变来源被删 / 过期后这次运行内仍显示旧缩略图,
 * 打开原图照旧完整校验(attachmentBytes 'full');群文件被改写、删掉、收回权限,它的元数据会变,键就换了或直接画成那个状态。
 */
function thumbnailEntry(source: AttachmentSource, metadata?: FileMetadata) {
  const sourceKey = sourceKeyOf(source)
  const model = immutableSource(source) || metadata?.status === 'ready' && metadata.revision.sha256 ? immutableThumb : liveThumb
  const args = [sourceKey, metadata?.status === 'ready' ? metadata.revision.sha256 : metadata?.status ?? null, source, metadata ?? null] as const
  return { model, args }
}

/**
 * The thumbnail this run already read of this content, at once. Found by source and content alone: the rest of the metadata
 * (a row's, then the file's as it is now) does not change the bytes.
 */
function keptThumb(source: AttachmentSource, metadata?: FileMetadata) {
  const { model, args: [sourceKey, content] } = thumbnailEntry(source, metadata)
  if (model !== immutableThumb) return null
  for (const { reading } of model.entries(sourceKey, content)) if (reading.state === 'value' && reading.value.status === 'ready') return reading.value
  return null
}

export async function sessionThumb(source: AttachmentSource, metadata?: FileMetadata): Promise<AttachmentBytes> {
  const kept = keptThumb(source, metadata)
  if (kept) return kept
  const { model, args } = thumbnailEntry(source, metadata)
  const bytes = await model.fetch(...args)
  // Bytes still on their way from the sender are read again next time, not remembered for the run; so is any answer but the
  // bytes for a folder file's sha (it may be refused now and not later).
  const onlyBytes = model === immutableThumb && !immutableSource(source)
  if (bytes.status === 'pending' || bytes.status === 'unsent' || onlyBytes && bytes.status !== 'ready') await model.reset(...args)
  return bytes
}

/** A thumbnail's link goes to each mounted surface showing that source. */
function listeners<T extends unknown[]>() {
  const sets = new Map<string, Set<(...args: T) => void>>()
  return {
    listen(key: string, listener: (...args: T) => void): () => void {
      let set = sets.get(key)
      if (!set) sets.set(key, set = new Set())
      set.add(listener)
      return () => { set.delete(listener); if (!set.size) sets.delete(key) }
    },
    tell(key: string, ...args: T) { sets.get(key)?.forEach((listener) => listener(...args)) },
  }
}
/** A thumbnail's link (its size) arrives before its bytes. */
const linkListeners = listeners<[FileRevision]>()
const readThumb = (_accountId: string, sourceKey: string, _metadataKey: string | null, source: AttachmentSource, metadata: FileMetadata | null) =>
  attachmentBytes(source, 'thumb', (link) => linkListeners.tell(sourceKey, link), metadata ?? undefined)
// `always`: a thumbnail this device keeps is drawn whatever the network.
const immutableThumb = replica({ name: 'attachment-thumb', scope: 'account', networkMode: 'always', read: readThumb, fresh: Infinity, keep: THUMB_GC_MS })
const liveThumb = replica({ name: 'attachment-thumb-live', scope: 'account', networkMode: 'always', read: readThumb, keep: THUMB_GC_MS })

/**
 * The receipt names bytes already held by the sender. The normal thumbnail read still decides their availability.
 * Three tiers, each a narrower claim: `optimistic` is a sending row's own blob URL, always shown; `local` is this
 * account's held copy of a committed row, shown unless its metadata or the cached thumbnail read refused the file;
 * `direct` is that copy when the row's metadata already says ready or pending, shown without starting a read.
 */
function filePresentation(source: AttachmentSource, variant: AttachmentVariant, metadata: FileMetadata | undefined, messageId?: string) {
  const optimistic = source.kind === 'url' && source.url.startsWith('blob:') ? source.url : null
  const sent = variant === 'thumb' ? sentFilePreview(source, messageId, revisionSha(metadata)) : undefined
  const cached = sent && !metadata && !optimistic ? thumbnailEntry(source, metadata) : undefined
  const reading = cached?.model.peek(...cached.args)
  const status = metadata?.status ?? (reading?.state === 'value' ? reading.value.status : undefined)
  const refused = status && status !== 'pending' && status !== 'ready'
  // This account staged these bytes and the receipt named their address. With no row metadata, join the
  // usual thumbnail read while displaying them. Its result (including refusal) is authoritative.
  const local = !refused && reading?.state !== 'error' ? sent : undefined
  const preview = optimistic ?? local?.previewUrl
  const direct = optimistic ?? (metadata?.status === 'ready' || metadata?.status === 'pending' ? sent?.previewUrl : undefined)
  function presentation(view: AttachmentView): AttachmentView {
    if (reading?.state === 'error') return view.status === 'failed' ? view : { status: 'failed', holder: null }
    if (variant === 'thumb' && refused) {
      if (status === 'expired' && view.status === 'expired') return view
      return { status: status === 'failed' ? 'unsent' : status }
    }
    if (preview) return { status: 'ready', objectUrl: preview }
    return view
  }
  return { sent, local, direct, presentation }
}

/**
 * 气泡 / 预览用:给一个 object URL;failed 时 retry() 丢掉记着的链接重新签、重新下。
 * enabled = false 时什么都不取(气泡还没滚到眼前:lazy 要推迟的是这次请求,blob URL 上的 loading="lazy" 不管用)。
 */
async function stickerMotionOf(source: AttachmentSource, preview: AttachmentBytes) {
  if (preview.status !== 'ready') return
  const rev = preview.link
  if (rev.content_type !== 'image/webp' || !rev.sha256 || rev.size_bytes > MAX_STICKER_BYTES
    || (rev.width ?? 0) > 512 || (rev.height ?? 0) > 512 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const { boundedStickerMotion } = await import('../stickers/stickerMessageMotion')
  if (await boundedStickerMotion(preview.blob)) return // The normal preview is already animated.
  // Keep the normal preview available. Only ask the same verified reader for this exact small original.
  const actual = await readAttachmentBytes(source, 'full', undefined, { status: 'ready', revision: rev }, undefined, rev.sha256)
  if (actual.status === 'ready' && await boundedStickerMotion(actual.blob)) return actual
}

/**
 * @@@one-address - Chromium paints an address it has loaded with the frame that mounts it, a new one only after a load. So
 * a thumbnail this run keeps has one address: while anything shows it, and as long after as an unused thumbnail is kept.
 * It holds an <img> of its own, or Chromium drops what it loaded from an address nothing refers to (seen after five minutes).
 */
type Address = { url: string; loaded: HTMLImageElement; shown: number; idle?: ReturnType<typeof setTimeout> }
const addresses = new Map<Blob, Address>()
onAccountChange(() => {
  for (const { url, idle } of addresses.values()) {
    clearTimeout(idle)
    URL.revokeObjectURL(url)
  }
  addresses.clear()
})
function newAddress(blob: Blob): Address {
  const url = URL.createObjectURL(blob), loaded = new Image()
  loaded.src = url
  return { url, loaded, shown: 0 }
}
function keptAddress(blob: Blob): { url: string; release: () => void } {
  const address = addresses.get(blob) ?? newAddress(blob)
  addresses.set(blob, address)
  clearTimeout(address.idle)
  address.shown += 1
  return {
    url: address.url,
    release: () => {
      if (--address.shown || addresses.get(blob) !== address) return
      address.idle = setTimeout(() => {
        addresses.delete(blob)
        URL.revokeObjectURL(address.url)
      }, THUMB_GC_MS)
    },
  }
}
/** An address for one surface alone. */
function ownAddress(blob: Blob): { url: string; release: () => void } {
  const url = URL.createObjectURL(blob)
  return { url, release: () => URL.revokeObjectURL(url) }
}

/** Fetched thumbnails decode off the main thread; one kept from earlier in this run is painted with its first frame. */
export const thumbnailDecoding = (view: AttachmentView) => view.status === 'ready' && view.link && !view.kept || view.status === 'loading' && view.link ? 'async' : 'sync'

export function useAttachmentObjectUrl(source: AttachmentSource, variant: AttachmentVariant = 'full', enabled = true, given?: FileMetadata, messageId?: string, sticker?: boolean): AttachmentView & { retry: () => void } {
  const [view, setView] = useState<AttachmentView>({ status: 'loading' })
  // Its sender's bytes arrived or were refused after the message said 'pending': what the message said no longer holds.
  const changed = useAttachmentChange(messageId)
  const metadata = changed && given?.status === 'pending' ? undefined : given
  const [attempt, setAttempt] = useState(0)
  const owned = useRef<(() => void) | null>(null), onScreen = useRef<Blob | null>(null), shown = useRef(false), awaited = useRef(false)
  const previousSource = useRef<{ key: string; messageId?: string } | null>(null)
  const sourceKey = sourceKeyOf(source)
  const metadataKey = metadata?.status === 'ready' ? metadata.revision.sha256 : metadata?.status
  const { sent, local, direct, presentation } = filePresentation(source, variant, metadata, messageId)
  useEffect(() => local && retainSentPreview(local), [local])
  useEffect(() => () => {
    owned.current?.()
    owned.current = onScreen.current = null
  }, [])
  // @@@first-frame - a layout effect: a picture this run already read (its group left and come back to) is on the bubble
  // before the first paint, ❌ an empty box while the same bytes are read again.
  useLayoutEffect(() => {
    const show = (next: AttachmentView, release: (() => void) | null = null, blob: Blob | null = null) => {
      owned.current?.()
      owned.current = release
      onScreen.current = blob
      shown.current = next.status === 'ready'
      setView(next)
    }
    const previous = previousSource.current
    const sameAttachment = previous?.key === sourceKey || !!messageId && previous?.messageId === messageId
    previousSource.current = { key: sourceKey, messageId }
    if (!sameAttachment) {
      awaited.current = false
      show({ status: 'loading' })
    }
    if (direct) { show({ status: 'ready', objectUrl: direct }); return }
    const thumb = variant === 'thumb'
    const readable = !metadata || metadata.status === 'ready'
    const address = (blob: Blob) => thumb && keptThumb(source, metadata)?.blob === blob ? keptAddress(blob) : ownAddress(blob)
    const kept = thumb && readable ? keptThumb(source, metadata) : null
    if (kept && !onScreen.current) {
      const { url, release } = keptAddress(kept.blob)
      show({ status: 'ready', objectUrl: url, link: kept.link, kept: true }, release, kept.blob)
    }
    if (!enabled) return
    let alive = true
    const isAlive = () => alive
    const replacing = shown.current
    const showBytes = async (bytes: AttachmentBytes) => {
      if (!isAlive()) return
      if (bytes.status === 'pending') {
        // The sender draws its own copy under the ring; everyone else waits for the message's file to change (pushed).
        const sent = sentFilePreview(source, messageId)
        if (sent) return show({ status: 'ready', objectUrl: sent.previewUrl })
        // Without a held preview, only a row resumed after a restart still has its local bytes here.
        const own = sentFileCopy(source) ?? (messageId ? sentFileOf(messageId) ?? resumingCopy(messageId) : null)
        if (own) { const { url, release } = ownAddress(own); return show({ status: 'ready', objectUrl: url }, release) }
        awaited.current = true
        return show({ status: 'pending' })
      }
      if (bytes.status === 'expired' && bytes.thumb) { const { url, release } = ownAddress(bytes.thumb); return show({ status: 'expired', objectUrl: url }, release) }
      if (bytes.status !== 'ready') return show({ status: bytes.status })
      if (onScreen.current === bytes.blob) return
      const sent = sentFilePreview(source, messageId, bytes.link.sha256)
      if (sent && sent.file === bytes.blob) return show({ status: 'ready', objectUrl: sent.previewUrl, link: bytes.link })
      const { url, release } = address(bytes.blob)
      // Pixels already on screen are swapped only once the new ones are decoded: the <img> never paints empty between them.
      if (replacing || awaited.current) {
        const image = new Image()
        image.src = url
        await image.decode().catch(() => undefined) // The displayed image still paints as it can.
      }
      if (!isAlive()) return release()
      show({ status: 'ready', objectUrl: url, link: bytes.link, ...(awaited.current ? { arrived: true } : {}) }, release, bytes.blob)
    }
    if (thumb && metadata && metadata.status !== 'ready' && metadata.status !== 'expired') {
      if (metadata.status === 'pending') void showBytes({ status: 'pending' })
      else show({ status: metadata.status === 'failed' ? 'unsent' : metadata.status })
      return
    }
    // @@@keep-ready - a new source for the same attachment (a sent row's preview → its committed file) keeps the
    // pixels on screen until the new bytes are ready. A different attachment is a different component (its key).
    const showLoading = (next: Extract<AttachmentView, { status: 'loading' }>) =>
      setView(current => current.status === 'ready' || current.status === 'pending' ? current : next)
    showLoading({ status: 'loading' })
    const onLink = (link: FileRevision) => { if (isAlive()) showLoading({ status: 'loading', link }) }
    const stopListening = thumb ? linkListeners.listen(sourceKey, onLink) : undefined
    const reading = thumb ? sessionThumb(source, metadata) : attachmentBytes(source, variant, onLink, metadata)
    void reading.then(
      async bytes => {
        await showBytes(bytes)
        if (!thumb || !sticker || !isAlive()) return
        try {
          const motion = await stickerMotionOf(source, bytes)
          if (motion) await showBytes(motion)
        } catch (error) { log.warn({ error }, 'sticker animation could not be displayed') }
      },
      async (error: unknown) => {
        // A used-up transfer allowance (`@@@transfer-full`) is why: no machine to wait for.
        const why = transferBudgetText(error)
        const holder = !why && source.kind === 'item' ? await unreadableHolder(source.itemId) : null
        if (isAlive()) show({ status: 'failed', holder, ...(why ? { why } : {}) })
      },
    )
    return () => {
      alive = false
      stopListening?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sourceKey 就是 source 的身份
  }, [sourceKey, metadataKey, messageId, variant, attempt, enabled, changed, direct, sent, sticker])
  const retry = useCallback(() => {
    setAttempt((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey])
  return { ...presentation(view), retry }
}

/** `reader`'s address of an original only when this device already has its bytes: nothing is downloaded. */
function keptOriginal(source: AttachmentSource, reader: { load(): Promise<string> }): () => Promise<string | null> {
  return async () => {
    const known = await knownFile(source)
    return known && await hasLocalAttachmentCopy(known.sha256, known.content_type) ? reader.load() : null
  }
}

/** One file in the shared viewer: the bubble's thumbnail cache first, then the verified original, each read when shown. */
function attachmentImageItem(source: AttachmentSource, fileName: string, origin?: ImageViewerItem['source']): ImageViewerItem {
  const file: NonNullable<ImageViewerItem['file']> = { name: fileName }
  const read = async (variant: AttachmentVariant, progress: FileProgress) => {
    const bytes = await (variant === 'thumb' ? sessionThumb(source) : attachmentBytes(source, 'full', undefined, undefined, progress))
    if (bytes.status !== 'ready') throw new Error(bytes.status)
    file.contentType = bytes.link.content_type
    // The record's size reaches the viewer with the first pixels, so the thumbnail is laid out as the original.
    const { width, height } = bytes.link
    if (!item.size && width && height) item.size = { width, height }
    return bytes.blob
  }
  const preview = createImageRead(progress => read('thumb', progress))
  const full = createImageRead(progress => read('full', progress))
  const item: ImageViewerItem = {
    url: '', alt: fileName, file, source: origin,
    preview: preview.load, full: full.load, kept: keptOriginal(source, full),
    release: () => { preview.release(); full.release() },
    fileSource: attachmentFileRef(source) ? source : undefined,
    resource: source.kind === 'item' ? { kind: 'file', target: { kind: 'file', itemId: source.itemId } } : undefined,
  }
  return item
}

/**
 * Open the shared viewer now; use the bubble's thumbnail cache and verified lazy original. `picture`: the thumbnail the
 * click was on, already drawn: the viewer opens out of it with its pixels, and only the original is read after it.
 * `size`: the original's, as its message knows it: the thumbnail is laid out as the original from the first frame.
 */
export function openAttachmentImage(source: AttachmentSource, fileName: string, origin?: ImageViewerItem['source'], { picture, size }: { picture?: HTMLImageElement; size?: Size } = {}): void {
  const item = attachmentImageItem(source, fileName, origin)
  if (size) item.size = size
  if (!picture?.complete || !picture.naturalWidth) return openImageViewer([item])
  item.url = picture.currentSrc || picture.src
  item.thumb = picture
  delete item.preview
  void openViewerFromClick([item], 0)
}

/** The file record's size: the picture is laid out as its original from the first frame (@@@thumb-is-not-the-size). */
async function recordedSizeOf(item: ImageViewerItem): Promise<Size | null> {
  const target = item.resource?.target
  if (target?.kind !== 'file') return null
  const file = await fileMetadata(target.itemId)
  return file.status === 'ready' && file.revision.width && file.revision.height ? { width: file.revision.width, height: file.revision.height } : null
}

/** A mounted bubble lends a retryable original reader and owns the URLs until it unmounts. */
export function registerAttachmentImage(thumb: HTMLImageElement, source: AttachmentSource, file: NonNullable<ImageViewerItem['file']>,
  origin?: ImageViewerItem['source'], size?: Size): () => void {
  const reader = createImageRead(async (progress) => {
    const bytes = await attachmentBytes(source, 'full', undefined, undefined, progress)
    if (bytes.status !== 'ready') throw new Error(bytes.status)
    return bytes.blob
  })
  const resource = source.kind === 'item' ? { kind: 'file' as const, target: { kind: 'file' as const, itemId: source.itemId } } : undefined
  const unregister = registerFullImage(thumb, { full: reader.load, kept: keptOriginal(source, reader), ...(attachmentFileRef(source) ? { fileSource: source } : {}) }, resource, file, origin, size)
  return () => { unregister(); reader.release() }
}

/** How long the viewer waits for the clicked image's thumbnail (and so its size), to open from it rather than empty. */
export const VIEWER_THUMB_WAIT_MS = 120

/**
 * Chat images opened from a page that shows several (an App's `among`): the viewer pages through them from `index`. The
 * clicked one's thumbnail is waited for a moment, so the viewer opens from `box` (its picture on the window) with its
 * pixels and size; without them it fades in, and they follow.
 */
export function openAttachmentImages(images: readonly ViewedImage[], index: number, origin?: ImageViewerItem['source'], box?: ViewBox): Promise<void> {
  const items = images.map((image) => attachmentImageItem({ kind: 'item', itemId: image.itemId }, image.name, origin))
  return openViewerFromClick(items, index, box)
}

let latestClick = 0

/** Images a page showed, opened from the clicked one's picture (`box`, on the window) once its first pixels are here — or soon. */
export async function openViewerFromClick(items: ImageViewerItem[], index: number, box?: ViewBox): Promise<void> {
  const clicked = Number.isInteger(index) && index >= 0 ? items.at(index) : undefined
  if (!clicked || (!clicked.preview && !clicked.thumb)) throw new Error('The clicked image is not among the images to open')
  const click = ++latestClick
  if (box) clicked.thumbRect = box
  const firstFrame = clicked.preview ? clicked.preview().then(async url => {
    if (clicked.size || clicked.full) return { url, size: clicked.size }
    const image = new Image()
    image.src = url
    await image.decode()
    return { url, size: { width: image.naturalWidth, height: image.naturalHeight } }
  }).catch(() => null) : clicked.size ? null : recordedSizeOf(clicked).then(size => size && { url: clicked.url, size }).catch(() => null)
  const ready = await Promise.race([firstFrame, new Promise<null>((done) => setTimeout(done, VIEWER_THUMB_WAIT_MS, null))])
  if (click !== latestClick) return items.forEach(item => item.release?.())
  if (ready) Object.assign(clicked, ready)
  openImageViewer(items, index)
}

/** A working copy's image in the shared viewer: its bytes read when shown (`read`), its size from them. */
export function workingCopyImageItem(name: string, read: (progress: FileProgress) => Promise<Blob>): ImageViewerItem {
  const reader = createImageRead(read)
  return {
    url: '', alt: name, file: { name },
    preview: reader.load,
    release: reader.release,
  }
}

/**
 * Main saves (or opens, `open`) one attachment from this machine's copy on the desktop (`nativeDownload`); false where the
 * page does it; `saved: false`: the person cancelled. A deleted entry throws.
 */
async function savedByMain(source: AttachmentSource, fileName: string, open?: { folder?: string }): Promise<{ saved: boolean } | null> {
  const ref = attachmentFileRef(source)
  // @@@local-first: bytes already known are saved from this machine; only what is not here is asked for. A folder file is
  // written over: the server says what it is now.
  const known = source.kind === 'item' ? null : await knownFile(source)
  const saved = ref ? await nativeDownload(ref, readerOf(source), fileName, known?.sha256, open).catch((error: unknown) => { if (error instanceof MissingFileObjectError) throw new Error('missing'); throw error }) : null
  if (!saved) return null
  if ('status' in saved) throw new Error(saved.status === 'failed' ? 'unsent' : saved.status)
  if (saved.revision) await rememberFile(source, saved.revision, true).catch((error: unknown) => log.warn({ error }, 'file not remembered'))
  return saved
}

/**
 * Save one attachment to this device, said from the tap to the end (@@@save-feedback): main does it on the desktop
 * (`nativeDownload`), the page elsewhere. A deleted entry throws.
 */
async function maySaveAttachment(source:AttachmentSource,fileName:string) {
  const policy = currentInteractionPolicy()
  if (policy?.refuseDownload?.()) return false
  return !policy?.checkDownload || (await policy.checkDownload(fileName,source.kind === 'message' ? source.messageId : null,source.kind === 'item' ? source.itemId : null) && policy === currentInteractionPolicy())
}

/** `tellFileSaved` for an attachment that is a chat's file; a link or a session's output is none. */
export function tellSourceSaved(source: AttachmentSource): void {
  const ref = attachmentFileRef(source)
  if (ref) tellFileSaved(ref, readerOf(source))
}

export async function downloadAttachment(source: AttachmentSource, fileName: string): Promise<void> {
  if (!await maySaveAttachment(source,fileName)) return
  const result = await saveWithFeedback(sourceKeyOf(source), fileName, async (task) => {
    const main = await savedByMain(source, fileName)
    if (main) return { saved: main.saved, announced: true }
    const bytes = await attachmentBytes(source, 'full', undefined, undefined, task.progress)
    if (bytes.status !== 'ready') throw new Error(bytes.status)
    return task.save(bytes.blob, fileName)
  })
  if (result.saved) tellSourceSaved(source)
}

/**
 * Only the original capability can cross the system-open boundary. On the desktop main saves the person's own copy, in a
 * folder named for the chat (`folder`), and opens it; elsewhere the page hands the file to the platform.
 */
export async function openAttachmentInSystemApp(source: AttachmentSource, fileName: string, folder?: string | null): Promise<void> {
  if (!platform.capabilities.externalFileOpen) throw new Error('External file open is unavailable on this platform')
  if (!await maySaveAttachment(source,fileName)) return
  if (await savedByMain(source, fileName, folder ? { folder } : {})) return tellSourceSaved(source)
  await withHandoverNotice(i18n.t('forward.preparingOpen', { ns: 'messaging' }), async (signal, open) => {
    const file = await open((progress) => resolveAttachment(source, { progress }))
    if (file.status !== 'ready') throw new Error(file.status)
    signal.addEventListener('abort', () => void file.dispose(), { once: true })
    if (signal.aborted) await file.dispose()
    signal.throwIfAborted()
    await openFileHandle(file, fileName)
    tellSourceSaved(source)
  })
}
export const openFileHandle = (file: FileHandle, fileName: string) => platform.openRemoteFile(file, fileName)

export { keepSentAttachment, localAttachmentCopy } from '../attachmentLocalCopies'
