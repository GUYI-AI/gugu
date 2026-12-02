import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { FileReadRevokedError, isFileAccessRefusal, MissingFileObjectError, shownFileBlob, requireFileRevision, type FileHandle, type FileMetadata, type FileProgress, type FileRevision } from '@gugu/core/shared/fileResolver'
import { attachmentFileRef, type AttachmentSource } from '@gugu/core/shared/ui/attachmentModels'
import { resolveFile, fileReader, fileReadSignal, attachmentCache, attachmentCacheOrigin, putAttachment, knownFileVersion, forgetFileVersion, nativeDownload, fileMetadata, mainKeepsFiles } from '../fileAccess'
import { fullKey, keptAttachmentCopy, localAttachmentCopy } from '../attachmentLocalCopies'
import { onAccountChange, replica } from '../replica'
import { unreadableHolder, type UnreadableHolder } from '../fileHost'
import { platform } from '../../platform'
import { openImageViewer, registerFullImage, type ImageViewerItem, type Size } from '../imageViewer'
import type { ViewBox, ViewedImage } from '@/session/shared/extensions/app-runtime-protocol'
import type { LocalPicture } from './imagePreview'
import { rendererLogger } from '../log'
import { retainSentPreview, sentFileCopy, sentFileOf, sentFilePreview, THUMB_GC_MS } from '../sentFileCopies'
import { resumingCopy } from '../attachmentUploads'
import { useAttachmentChange } from '../attachmentChanges'
import { sessionFileReader } from '../sessionFileReaders'
import { createImageRead } from '../imageRead'

const log = rendererLogger('attachment-bytes')

/**
 * `showFirst`: the bytes before the read acknowledgement, for a reader that can take them down. `progress`: how far they have
 * come. `lastKnown`: the version the caller already holds (the resolver's).
 */
export async function resolveAttachment(source: AttachmentSource, options: { showFirst?: true; progress?: FileProgress; lastKnown?: FileRevision } = {}) {
  const ref = attachmentFileRef(source)
  const file = ref ? await resolveFile(ref, fileReader(), { signal: fileReadSignal(), ...options }) : { status: 'gone' as const, sha256: null }
  if (file.status === 'ready') void rememberVersion(source, file.revision)
  // Refused this reader (gone, expired), a card with no version known as well: that version is forgotten.
  else if (ref && (file.status === 'gone' || file.status === 'expired')) await forgetVersion(source).catch((error: unknown) => log.warn({ error }, 'refused file not forgotten'))
  return file
}

/**
 * @@@local-first - Which version an immutable source is (a message's file, an attachment, a chat-folder version) is its
 * message's to say, or one this account read here before: on the desktop main's record (`knownFileVersion`, a chat-folder
 * version read or sent here), elsewhere learned from its first resolve and remembered beside the bytes, in this account's
 * Cache Storage. Opening it again shows that version's bytes on this machine (this run's preview read, this machine's disk,
 * the kept copy) without waiting for the server, which is asked once behind them (the resolver's `lastKnown`). Only bytes
 * that are not here are authorized and fetched. A refusal (withdrawn, gone, moved on) takes shown bytes down; one that
 * refuses this reader the version (`isFileAccessRefusal`) also forgets it. Offline or a timeout leaves them.
 */
const versionKey = (accountId: string, sourceKey: string) => `${attachmentCacheOrigin}/account/${encodeURIComponent(accountId)}/source/${encodeURIComponent(sourceKey)}`
const versions = new Map<string, FileRevision>()
onAccountChange(() => versions.clear())
function versionKeysOf(source: AttachmentSource, revision: FileRevision): string[] {
  const keys = [sourceKeyOf(source)]
  if (revision.item_id && revision.version !== undefined) keys.push(sourceKeyOf({ kind: 'item', itemId: revision.item_id, version: revision.version }))
  return [...new Set(keys)]
}
/** In memory from its resolve (a preview opened during the read joins it); beside the bytes (`persist`) once they are here. */
async function rememberVersion(source: AttachmentSource, revision: FileRevision, persist = false) {
  if (mainKeepsFiles || !immutableSource(source) || source.kind === 'session-file' || !revision.sha256) return
  const accountId = fileReader().accountId
  for (const sourceKey of versionKeysOf(source, revision)) {
    const key = versionKey(accountId, sourceKey)
    versions.set(key, revision)
    if (persist) await putAttachment(key, new Blob([JSON.stringify(revision)], { type: 'application/json' }))
  }
}
/**
 * Refused this reader: the version no longer opens from this machine's bytes. On the desktop main records only chat-folder
 * versions (`knownVersion`), so a source naming no item has nothing there to forget.
 */
async function forgetVersion(source: AttachmentSource, revision?: FileRevision) {
  const item = revision?.item_id && revision.version !== undefined ? { itemId: revision.item_id, version: revision.version } : source.kind === 'item' ? source : null
  if (mainKeepsFiles) { if (item) await forgetFileVersion(item.itemId, item.version); return }
  const key = versionKey(fileReader().accountId, sourceKeyOf(source))
  versions.delete(key)
  await (await attachmentCache()).delete(key)
}
async function knownVersion(source: AttachmentSource): Promise<FileRevision | null> {
  if (mainKeepsFiles) return source.kind === 'item' ? knownFileVersion(source.itemId, source.version) : null
  if (!immutableSource(source) || source.kind === 'session-file') return null
  const key = versionKey(fileReader().accountId, sourceKeyOf(source))
  const remembered = versions.get(key)
  if (remembered) return remembered
  const hit = await (await attachmentCache()).match(key)
  if (!hit) return null
  try {
    const revision = JSON.parse(await (await hit.blob()).text()) as FileRevision
    requireFileRevision(revision)
    if (!revision.sha256) return null
    versions.set(key, revision)
    return revision
  } catch (error) { log.warn({ error }, 'remembered file version unreadable'); return null }
}
export async function attachmentMetadata(source: AttachmentSource): Promise<FileMetadata> {
  if (source.kind === 'session-file') return { status: 'ready', revision: sessionFileRevision(source, '', 0) }
  const file = await resolveAttachment(source)
  if (file.status !== 'ready') return file
  await file.dispose(); return { status: 'ready', revision: file.revision }
}

export async function attachmentPreview(source: AttachmentSource, metadata?: FileMetadata) {
  const ref = attachmentFileRef(source)
  return ref ? resolveFile(ref, fileReader(), { purpose: 'preview', metadata, signal: fileReadSignal() }) : { status: 'gone' as const, sha256: null }
}
async function sessionFileBytes(source: Extract<AttachmentSource, { kind: 'session-file' }>): Promise<AttachmentBytes> {
  const read = sessionFileReader(source.sessionId)
  if (!read) throw new Error('This file is kept in its task on another view; open it from that task')
  const blob = await read(source.path)
  return { status: 'ready', blob, link: sessionFileRevision(source, blob.type, blob.size) }
}
function sessionFileRevision(source: Extract<AttachmentSource, { kind: 'session-file' }>, contentType: string, size: number): FileRevision {
  return { source: 'local', file_name: source.path.split(/[\\/]/).at(-1) ?? '', content_type: contentType, size_bytes: size, sha256: source.sha256 }
}
export type AttachmentVariant = 'full' | 'thumb'

/** 一个附件来源的身份(effect 的依赖):每次渲染重新解析出来的对象不同,身份相同。 */
export function sourceKeyOf(source: AttachmentSource): string {
  return source.kind === 'url' ? `url:${source.url}` : source.kind === 'item' ? `item:${source.itemId}@${source.version}` : source.kind === 'message' ? `msg:${source.messageId}` : source.kind === 'attachment' ? `attachment:${source.attachmentId}` : source.kind === 'session-file' ? `session-file:${JSON.stringify([source.sessionId, source.path, source.sha256])}` : 'gone'
}

/** `acknowledged`: only for 'shown' — the bytes came before the server acknowledged the read; rejecting means take them down. */
/** `pending`: its message declared it and its sender's upload is still on its way; `unsent`: that upload did not complete. */
/** `expired` with `thumb`: a thumbnail read of an image whose original expired, its sender's preview. */
export type AttachmentBytes = { status: 'ready'; blob: Blob; link: FileRevision; acknowledged?: Promise<void> } | { status: 'gone' | 'missing' | 'pending' | 'unsent' } | { status: 'expired'; thumb?: Blob }
type ReadBytes = Exclude<AttachmentBytes, { status: 'unsent' }> | { status: 'failed' }

/** Thumbnails only display; original blobs are created exclusively from a fully verified file handle. */
/** `progress`: how far the original's bytes have come, while they are read (the file preview's bar). */
export async function attachmentBytes(source: AttachmentSource, variant: AttachmentVariant | 'shown' = 'full', onLink?: (link: FileRevision) => void, metadata?: FileMetadata, progress?: FileProgress): Promise<AttachmentBytes> {
  try { const bytes = await readAttachmentBytes(source, variant, onLink, metadata, progress); return bytes.status === 'failed' ? { status: 'unsent' } : bytes }
  catch (error) { if (error instanceof MissingFileObjectError) return { status: 'missing' }; throw error }
}

function readAttachmentBytes(source: AttachmentSource, variant: AttachmentVariant | 'shown', onLink?: (link: FileRevision) => void, metadata?: FileMetadata, progress?: FileProgress): Promise<ReadBytes> {
  if (source.kind === 'session-file') return sessionFileBytes(source)
  if (variant === 'thumb') return readAttachmentThumbnail(source, metadata, onLink)
  return readAttachmentOriginal(source, variant, onLink, metadata, progress)
}

async function readAttachmentThumbnail(source: AttachmentSource, metadata?: FileMetadata, onLink?: (link: FileRevision) => void): Promise<ReadBytes> {
  // A full copy already on this device (sent from here, or opened before) is the thumbnail: no signing, no download.
  const sent = sentFilePreview(source)
  const local = metadata?.status === 'ready' ? sent?.file ?? await localAttachmentCopy(metadata.revision.sha256, metadata.revision.content_type) : null
  if (local && metadata?.status === 'ready') return { status: 'ready', blob: local, link: metadata.revision }
  const preview = await attachmentPreview(source, metadata)
  if (preview.status === 'expired') return preview.content ? { status: 'expired', thumb: await preview.content() } : { status: 'expired' }
  if (preview.status !== 'ready') return preview
  try {
    onLink?.(preview.revision)
    const blob = sent?.file ?? await preview.content()
    if (!(blob instanceof Blob)) throw new Error('Expected an image preview')
    return { status: 'ready', blob, link: preview.revision }
  } finally { await preview.dispose() }
}

async function readAttachmentOriginal(source: AttachmentSource, variant: 'full' | 'shown', onLink?: (link: FileRevision) => void, metadata?: FileMetadata, progress?: FileProgress): Promise<ReadBytes> {
  // @@@local-first: the bytes of a version already known are shown without waiting for the server; only what is not here
  // is authorized and fetched.
  const known = metadata?.status === 'ready' ? metadata.revision : await knownVersion(source)
  const here = known ? await bytesHere(known, variant, progress) : null
  if (here) return here
  // A preview's progress is also told to previews of the same version that join this read (shownReads).
  let key: string | null = null
  const told: FileProgress | undefined = variant === 'shown' ? (...at) => { progress?.(...at); if (key) shownProgress.tell(key, ...at) } : progress
  const file = await resolveAttachment(source, { ...(variant === 'shown' ? { showFirst: true as const } : {}), ...(told ? { progress: told } : {}), ...(known ? { lastKnown: known } : {}) })
  if (file.status !== 'ready') return file
  onLink?.(file.revision)
  key = file.revision.sha256 === null ? null : fullKey(file.reader.accountId, file.revision.sha256)
  // A preview of this version may have begun reading since.
  const found = await bytesHere(file.revision, variant, progress)
  if (found) {
    await file.dispose()
    await rememberVersion(source, file.revision, true).catch((error: unknown) => log.warn({ error }, 'file version not remembered'))
    return found
  }
  return readResolvedAttachmentBytes(source, file, variant, key)
}

async function readResolvedAttachmentBytes(source: AttachmentSource, file: FileHandle, variant: 'full' | 'shown', key: string | null): Promise<ReadBytes> {
  // A preview that can take itself down shows the bytes before the server's read acknowledgement, as every reader shows
  // this machine's own bytes of a known version. The plaintext is kept only once acknowledged; a revoked read also removes
  // the copy an earlier open kept, and the version remembered.
  const read = shownFileBlob(file).then(({ blob, acknowledged }) => ({ blob,
    // The kept copy only saves a later download: failing to write it never takes down an acknowledged read.
    acknowledged: acknowledged.then(
      () => keepResolvedAttachmentBytes(source, file, key, blob).catch((error: unknown) => log.warn({ error }, 'acknowledged copy not kept')),
      error => discardRevokedAttachmentBytes(error, source, file, key),
    ) }))
  if (key && variant === 'shown') holdShown(key, read)
  const { blob, acknowledged } = await read
  if (variant !== 'shown') { acknowledged.catch(() => undefined); return { status: 'ready', blob, link: file.revision } }
  return { status: 'ready', blob, link: file.revision, acknowledged }
}

// Where there is no main process the page keeps what it read, and the version beside it, so the next opening finds them
// without asking. On the desktop main keeps both (its file cache, its record of the version).
async function keepResolvedAttachmentBytes(source: AttachmentSource, file: FileHandle, key: string | null, blob: Blob) {
  if (!key || mainKeepsFiles) return
  try {
    await putAttachment(key, blob)
    await rememberVersion(source, file.revision, true)
  } catch (error) { log.warn({ error }, 'authorized copy not kept') }
}

async function discardRevokedAttachmentBytes(error: unknown, source: AttachmentSource, file: FileHandle, key: string | null): Promise<never> {
  if (error instanceof FileReadRevokedError || error instanceof MissingFileObjectError) {
    await Promise.all([key && (await attachmentCache()).delete(key), isFileAccessRefusal(error) && forgetVersion(source, file.revision)])
      .catch((forgetting: unknown) => log.warn({ error: forgetting }, 'refused file not forgotten'))
  }
  throw error
}

/**
 * This version's bytes already read: a preview's read of it in this run (finished, or on its way: joined with its
 * progress), else, where there is no main process, the copy the page kept. This machine's disk is the resolver's (`here`).
 */
async function bytesHere(revision: FileRevision, variant: AttachmentVariant | 'shown', progress?: FileProgress): Promise<ReadBytes | null> {
  if (!revision.sha256) return null
  const key = fullKey(fileReader().accountId, revision.sha256)
  const held = variant === 'shown' ? shownReads.get(key) : undefined
  if (held) {
    const stop = progress ? shownProgress.listen(key, progress) : () => undefined
    try {
      const { blob, acknowledged } = await held.read
      touchShown(key)
      return { status: 'ready', blob, link: revision, acknowledged }
    } finally { stop() }
  }
  const blob = await keptAttachmentCopy(revision.sha256, revision.content_type)
  return blob ? { status: 'ready', blob, link: revision } : null
}

/**
 * A preview's bytes of a version, by account and sha: a preview of that version mounted
 * again (its group left and come back to, its tab out of the retained window) shows them without moving or hashing 10 MB
 * again, and one mounted while they are on their way joins that read and its progress — ❌ a second read from the start.
 * At most SHOWN_KEEP_BYTES are kept, least recently opened dropped first (Cache Storage still has them); a read that fails,
 * or whose acknowledgement does, is dropped.
 */
export const SHOWN_KEEP_BYTES = 32 * 1024 ** 2
type ShownRead = { blob: Blob; acknowledged: Promise<void> }
const shownReads = new Map<string, { read: Promise<ShownRead>; size?: number }>()
const shownProgress = listeners<Parameters<FileProgress>>()
onAccountChange(() => shownReads.clear())
function holdShown(key: string, read: Promise<ShownRead>) {
  const entry: { read: Promise<ShownRead>; size?: number } = { read }
  shownReads.set(key, entry)
  const drop = () => { if (shownReads.get(key) === entry) shownReads.delete(key) }
  read.then(({ blob, acknowledged }) => {
    acknowledged.catch(drop)
    if (shownReads.get(key) !== entry) return
    entry.size = blob.size
    touchShown(key)
  }, drop)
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
  | { status: 'ready'; objectUrl: string; link?: FileRevision; arrived?: true; picture?: LocalPicture }
  | { status: 'gone' }
  /** objectUrl: its preview, which outlived the original. */
  | { status: 'expired'; objectUrl?: string }
  | { status: 'missing' }
  | { status: 'failed'; holder: UnreadableHolder | null }
  /** Its sender's upload is still on its way (the bubble keeps looking); unsent: it did not complete. */
  | { status: 'pending' }
  | { status: 'unsent' }

/** 内容不会变的来源:一条消息 / 一个附件 / 群文件的某一版。 */
const immutableSource = (source: AttachmentSource) => source.kind === 'message' || source.kind === 'attachment' || source.kind === 'item' || source.kind === 'session-file'

/**
 * 缩略图按来源记在读模型里(只在本次运行的内存里,不进快照)。本地缓存(Cache Storage)按内容哈希存,优先使用消息的固定版本元数据;旧行才需要先问 file-resolve:
 * 不记的话,每次重新挂载(切会话回来、120 行窗口换回来)都先等一个网络来回(实测 0.9–1.4 s 空占位)才画得出本地已有的图。
 * 不可变来源在本次运行里不再重问:被删 / 过期的文件这次运行内仍显示旧缩略图,打开原图照旧完整校验(attachmentBytes 'full')。
 */
function thumbnailEntry(source: AttachmentSource, metadata?: FileMetadata) {
  const sourceKey = sourceKeyOf(source)
  const model = immutableSource(source) ? immutableThumb : liveThumb
  const args = [sourceKey, metadata?.status === 'ready' ? metadata.revision.sha256 : metadata?.status ?? null, source, metadata ?? null] as const
  return { model, args }
}

export async function sessionThumb(source: AttachmentSource, metadata?: FileMetadata): Promise<AttachmentBytes> {
  const { model, args } = thumbnailEntry(source, metadata)
  const bytes = await model.fetch(...args)
  // Bytes still on their way from the sender (or refused) are read again next time, not remembered for the run.
  if (bytes.status === 'pending' || bytes.status === 'unsent') await model.reset(...args)
  return bytes
}

/** This device's copy of a declared attachment it is sending (this run's, or one a restart is uploading again). */
function ownPendingCopy(source: AttachmentSource, messageId: string | undefined): Blob | null {
  return sentFileCopy(source) ?? (messageId ? sentFileOf(messageId) ?? resumingCopy(messageId) : null)
}

/**
 * What a read says while it is on its way (a thumbnail's link, a preview's progress) goes to every surface showing that
 * source or version, each listening while it is mounted: the read itself is shared by all of them.
 */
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
const immutableThumb = replica({ name: 'attachment-thumb', scope: 'account', read: readThumb, fresh: Infinity, keep: THUMB_GC_MS })
const liveThumb = replica({ name: 'attachment-thumb-live', scope: 'account', read: readThumb, keep: THUMB_GC_MS })

/** The receipt names bytes already held by the sender. The normal thumbnail read still decides their availability. */
function filePresentation(source: AttachmentSource, variant: AttachmentVariant, metadata: FileMetadata | undefined, messageId?: string) {
  const optimistic = source.kind === 'url' && source.url.startsWith('blob:') ? source.url : null
  const sent = variant === 'thumb' ? sentFilePreview(source, messageId) : undefined
  const cached = sent && !metadata && !optimistic ? thumbnailEntry(source, metadata) : undefined
  const reading = cached?.model.peek(...cached.args)
  const status = metadata?.status ?? (reading?.state === 'value' ? reading.value.status : undefined)
  const refused = status && status !== 'pending' && status !== 'ready'
  // This account staged these bytes and the receipt named their version. With no row metadata, join the
  // usual thumbnail read while displaying them. Its result (including refusal) is authoritative.
  const local = !refused && reading?.state !== 'error' ? sent : undefined
  const preview = optimistic ?? local?.previewUrl
  const direct = optimistic ?? (metadata?.status === 'ready' || metadata?.status === 'pending' ? sent?.previewUrl : undefined)
  function presentation(view: AttachmentView): AttachmentView {
    if (reading?.state === 'error') return { status: 'failed', holder: view.status === 'failed' ? view.holder : null }
    if (variant === 'thumb' && refused) {
      if (status === 'expired' && view.status === 'expired') return view
      return { status: status === 'failed' ? 'unsent' : status }
    }
    if (preview) return { status: 'ready', objectUrl: preview, picture: local?.picture }
    return view
  }
  return { sent, local, direct, presentation }
}

/**
 * 气泡 / 预览用:给一个 object URL;failed 时 retry() 丢掉记着的链接重新签、重新下。
 * enabled = false 时什么都不取(气泡还没滚到眼前:lazy 要推迟的是这次请求,blob URL 上的 loading="lazy" 不管用)。
 */
export function useAttachmentObjectUrl(source: AttachmentSource, variant: AttachmentVariant = 'full', enabled = true, given?: FileMetadata, messageId?: string): AttachmentView & { retry: () => void } {
  const [view, setView] = useState<AttachmentView>({ status: 'loading' })
  // Its sender's bytes arrived or were refused after the message said 'pending': what the message said no longer holds.
  const changed = useAttachmentChange(messageId)
  const metadata = changed && given?.status === 'pending' ? undefined : given
  const [attempt, setAttempt] = useState(0)
  const owned = useRef<string | null>(null), shown = useRef(false), awaited = useRef(false)
  const previousSource = useRef<{ key: string; messageId?: string } | null>(null)
  const sourceKey = sourceKeyOf(source)
  const metadataKey = metadata?.status === 'ready' ? metadata.revision.sha256 : metadata?.status
  const { sent, local, direct, presentation } = filePresentation(source, variant, metadata, messageId)
  useEffect(() => local && retainSentPreview(local), [local])
  useEffect(() => () => { if (owned.current) URL.revokeObjectURL(owned.current) }, [])
  useEffect(() => {
    const show = (next: AttachmentView, objectUrl: string | null = null) => {
      if (owned.current) URL.revokeObjectURL(owned.current)
      owned.current = objectUrl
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
    if (direct) { show({ status: 'ready', objectUrl: direct, picture: sent?.picture }); return }
    if (!enabled) return
    const showLoading = (next: LoadingAttachmentView) => setView(current =>
      current.status === 'ready' || current.status === 'pending' ? current : next,
    )
    return watchAttachmentBytes({ source, sourceKey, messageId, variant, metadata }, shown, awaited, show, showLoading)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sourceKey 就是 source 的身份
  }, [sourceKey, metadataKey, messageId, variant, attempt, enabled, changed, direct, sent])
  const retry = useCallback(() => {
    setAttempt((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey])
  return { ...presentation(view), retry }
}

type AttachmentViewRead = {
  source: AttachmentSource
  sourceKey: string
  messageId: string | undefined
  variant: AttachmentVariant
  metadata: FileMetadata | undefined
}
type ShowAttachmentView = (next: AttachmentView, objectUrl?: string | null) => void
type LoadingAttachmentView = Extract<AttachmentView, { status: 'loading' }>

function watchAttachmentBytes(
  { source, sourceKey, messageId, variant, metadata }: AttachmentViewRead,
  shown: RefObject<boolean>,
  awaited: RefObject<boolean>,
  show: ShowAttachmentView,
  showLoading: (next: LoadingAttachmentView) => void,
): () => void {
  let alive = true
  const showBytes = (bytes: AttachmentBytes, replacing: boolean) =>
    presentAttachmentBytes(bytes, source, messageId, replacing, awaited, () => alive, show)
  if (variant === 'thumb' && metadata && metadata.status !== 'ready' && metadata.status !== 'expired') {
    if (metadata.status === 'pending') void showBytes({ status: 'pending' }, false)
    else show({ status: metadata.status === 'failed' ? 'unsent' : metadata.status })
    return () => { alive = false }
  }
  // @@@keep-ready - a new source for the same attachment (a sent row's preview → its committed file) keeps the
  // pixels on screen until the new bytes are ready. A different attachment is a different component (its key).
  const replacing = shown.current
  // The placeholder stays until the bytes are decoded: no empty frame between it and the picture.
  showLoading({ status: 'loading' })
  const onLink = (link: FileRevision) => alive && showLoading({ status: 'loading', link })
  const stopListening = variant === 'thumb' ? linkListeners.listen(sourceKey, onLink) : () => undefined
  ;(variant === 'thumb' ? sessionThumb(source, metadata) : attachmentBytes(source, variant, onLink, metadata)).then(
    bytes => showBytes(bytes, replacing),
    async () => {
      const holder = source.kind === 'item' ? await unreadableHolder(source.itemId, source.version) : null
      if (alive) show({ status: 'failed', holder })
    },
  )
  return () => {
    alive = false
    stopListening()
  }
}

async function presentAttachmentBytes(
  bytes: AttachmentBytes,
  source: AttachmentSource,
  messageId: string | undefined,
  replacing: boolean,
  awaited: RefObject<boolean>,
  isAlive: () => boolean,
  show: ShowAttachmentView,
) {
  if (!isAlive()) return
  if (bytes.status === 'pending') {
    // The sender draws its own copy under the ring; everyone else waits for the message's file to change (pushed).
    const sent = sentFilePreview(source, messageId)
    if (sent) return show({ status: 'ready', objectUrl: sent.previewUrl, picture: sent.picture })
    const own = ownPendingCopy(source, messageId)
    if (own) { const objectUrl = URL.createObjectURL(own); return show({ status: 'ready', objectUrl }, objectUrl) }
    awaited.current = true
    return show({ status: 'pending' })
  }
  if (bytes.status === 'expired' && bytes.thumb) { const objectUrl = URL.createObjectURL(bytes.thumb); return show({ status: 'expired', objectUrl }, objectUrl) }
  if (bytes.status !== 'ready') return show({ status: bytes.status })
  const sent = sentFilePreview(source, messageId)
  if (sent && sent.file === bytes.blob) return show({ status: 'ready', objectUrl: sent.previewUrl, link: bytes.link, picture: sent.picture })
  const objectUrl = URL.createObjectURL(bytes.blob)
  // Pixels already on screen are swapped only once the new ones are decoded: the <img> never paints empty between them.
  if (replacing || awaited.current) await decodedImage(objectUrl)
  if (!isAlive()) return URL.revokeObjectURL(objectUrl)
  show({ status: 'ready', objectUrl, link: bytes.link, ...(awaited.current ? { arrived: true } : {}) }, objectUrl)
}

function decodedImage(url: string): Promise<void> {
  const image = new Image()
  image.src = url
  return image.decode().catch(() => undefined) // An undecodable image still shows what the <img> itself makes of it.
}

/** One file in the shared viewer: the bubble's thumbnail cache first, then the verified original, each read when shown. */
function attachmentImageItem(source: AttachmentSource, fileName: string, origin?: ImageViewerItem['source']): ImageViewerItem {
  const file: NonNullable<ImageViewerItem['file']> = { name: fileName }
  const readers = new Map<AttachmentVariant, ReturnType<typeof createImageRead>>()
  const read = async (variant: AttachmentVariant, progress: FileProgress) => {
    const bytes = await (variant === 'thumb' ? sessionThumb(source) : attachmentBytes(source, 'full', undefined, undefined, progress))
    if (bytes.status !== 'ready') throw new Error(bytes.status)
    file.contentType = bytes.link.content_type
    // The record's size reaches the viewer with the first pixels, so the thumbnail is laid out as the original.
    const { width, height } = bytes.link
    if (!item.size && width && height) item.size = { width, height }
    return bytes.blob
  }
  for (const variant of ['thumb', 'full'] as const) readers.set(variant, createImageRead(progress => read(variant, progress)))
  const item: ImageViewerItem = {
    url: '', alt: fileName, file, source: origin,
    preview: readers.get('thumb')!.load, full: readers.get('full')!.load,
    release: () => { for (const reader of readers.values()) reader.release() },
    resource: source.kind === 'item' ? { kind: 'file', target: { kind: 'file', itemId: source.itemId, version: source.version } } : undefined,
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
async function recordedSize(itemId: string, version?: number): Promise<Size | null> {
  const file = await fileMetadata(itemId, version)
  return file.status === 'ready' && file.revision.width && file.revision.height ? { width: file.revision.width, height: file.revision.height } : null
}
function recordedSizeOf(item: ImageViewerItem): Promise<Size | null> {
  const target = item.resource?.target
  return target?.kind === 'file' ? recordedSize(target.itemId, target.version) : Promise.resolve(null)
}

/** A mounted bubble lends a retryable original reader and owns the URLs until it unmounts. */
export function registerAttachmentImage(thumb: HTMLElement, source: AttachmentSource, file: NonNullable<ImageViewerItem['file']>,
  origin?: ImageViewerItem['source'], size?: Size): () => void {
  const reader = createImageRead(async (progress) => {
    const bytes = await attachmentBytes(source, 'full', undefined, undefined, progress)
    if (bytes.status !== 'ready') throw new Error(bytes.status)
    return bytes.blob
  })
  const resource = source.kind === 'item' ? { kind: 'file' as const, target: { kind: 'file' as const, itemId: source.itemId, version: source.version } } : undefined
  const unregister = registerFullImage(thumb, reader.load, resource, file, origin, size)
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
  const items = images.map((image) => attachmentImageItem({ kind: 'item', itemId: image.itemId, version: image.version }, image.name, origin))
  return openViewerFromClick(items, index, box)
}

let latestClick = 0

/** Images a page showed, opened from the clicked one's picture (`box`, on the window) once its first pixels are here — or soon. */
export async function openViewerFromClick(items: ImageViewerItem[], index: number, box?: ViewBox): Promise<void> {
  const clicked = items[index]
  if (!clicked?.preview && !clicked?.thumb) throw new Error('The clicked image is not among the images to open')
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

/** Save one attachment to this computer: main does it on the desktop (`nativeDownload`), the page elsewhere. A deleted entry throws. */
export async function downloadAttachment(source: AttachmentSource, fileName: string): Promise<void> {
  const ref = source.kind === 'session-file' ? null : attachmentFileRef(source)
  // @@@local-first: a version already known is saved from this machine; only one that is not is asked for.
  const saved = ref ? await nativeDownload(ref, fileName, (await knownVersion(source))?.sha256).catch((error: unknown) => { if (error instanceof MissingFileObjectError) throw new Error('missing'); throw error }) : null
  if (saved && 'status' in saved) throw new Error(saved.status === 'failed' ? 'unsent' : saved.status)
  if (saved?.revision) await rememberVersion(source, saved.revision, true).catch((error: unknown) => log.warn({ error }, 'file version not remembered'))
  if (saved) return
  const bytes = await attachmentBytes(source)
  if (bytes.status !== 'ready') throw new Error(bytes.status)
  const { downloadBlob } = await import('../download')
  await downloadBlob(bytes.blob, fileName)
}

/** Only the original capability can cross the system-open boundary. */
export async function openAttachmentInSystemApp(source: AttachmentSource, fileName: string): Promise<void> {
  if (!platform.capabilities.externalFileOpen) throw new Error('External file open is unavailable on this platform')
  const file = await resolveAttachment(source)
  if (file.status !== 'ready') throw new Error(file.status)
  await openFileHandle(file, fileName)
}
export const openFileHandle = (file: FileHandle, fileName: string) => platform.openRemoteFile(file, fileName)

export { keepSentAttachment, localAttachmentCopy, localAttachmentUrl } from '../attachmentLocalCopies'
