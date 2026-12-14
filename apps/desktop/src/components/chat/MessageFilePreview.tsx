import { SquareArrowRight } from '@/lib/icons'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { messageActionItems } from './messageActionItems'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { onlineManager } from '@tanstack/react-query'
import { normalizeMimeType } from '@gugu/core/shared/imageMime.mjs'
import { readOnce, refreshFailure, useReplica, useReplicaFetching, valueOf } from '../../lib/replica'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { bindFileViewerMenu } from '../preview/file-viewer-menu'
import { quoteChatFile, selectedTextQuote } from '../preview/quote-preview-file'
import { isDownloadConnectionError, isTransientFileReadError } from '@gugu/core/cloud/fileDownloadRetry'
import { formatAttachmentSize, isMpegTsVideo, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { downloadBlob } from '../../lib/download'
import { chatDisplayName } from '@/session/renderer/lib/chat/chat-name'
import { attachmentBytes, downloadAttachment, openAttachmentImage, openAttachmentInSystemApp, openViewerFromClick, sourceKeyOf, videoAddress, workingCopyImageItem } from '../../lib/attachmentBytes'
import { sentFileCopy } from '../../lib/sentFileCopies'
import { FileReadRevokedError, MissingFileObjectError, isFileIntegrityError, isFileReadRefusal, revisionSha, type FileMetadata, type FileProgress } from '@gugu/core/shared/fileResolver'
import { rendererLogger } from '../../lib/log'
import { platform } from '../../platform'
import { holderText, unreadableHolder, useHolderBack } from '../../lib/fileHost'
import { messageForUser } from '../../lib/userFacingError'
import { link } from '../../lib/connection/link'
import { transferBudgetText } from '../../lib/files/transferBudgetText'
import { onFileReadsBack } from '../../lib/fileAccess'
import { useToast } from '../toastContext'
import { MessageFilePreviewPanel } from './MessageFilePreviewPanel'
import { classifyDocumentPreview, UNKNOWN_TEXT_MAX_BYTES, unknownFileText, type DocumentPreviewKind } from './documentPreview'
import { savedFileName } from '../../session/shared/extensions/app-runtime-protocol'
import { chatFolderPreview } from '../preview/chat-folder-preview-registration'
import type { FileTextSelection } from '../preview/FileTextContent'
import type { HtmlPreviewRegistration } from '../preview/HtmlPreviewFrame'
import type { FileViewerSelection } from '@/session/shared/preview/file-viewer-menu'
import { useFilePlace } from '../preview/file-place'
import { groupFileLink } from '@gugu/core/shared/ui/guguLink'
import { citeIntoConversation } from '@renderer/lib/editor/cite-into-conversation'
import { serverNow } from '@gugu/core/shared/serverClock'

const fileOpenLog = rendererLogger('chat/file-open')
/**
 * Show progress once a read has taken this long, or as soon as its bytes are coming over the network (progress):
 * bytes already on this machine (@@@local-first) are shown without it.
 */
const READING_SAID_AFTER_MS = 500
/**
 * How long a cold open's first read waits for the file's own type before it reads the opener's file (`@@@cold-open`).
 * The wait stands in for the resolve the read makes anyway: on dev, file-resolve answers in 150-400 ms, and the slowest
 * seen was about 1 s (desktop) and 1.7 s before it started (Android). 5 s is about three times the slowest seen. It is
 * also well under the 30 s egress limit, which bounds only a response's headers: a metadata answer whose body never ends
 * would otherwise hold "Preparing" for good. A late answer still applies once the first read is shown, as any update does.
 */
export const COLD_OPEN_TYPE_WAIT_MS = 5_000
/** No type, or the generic one, as `resolveAttachmentMimeType` counts them: it says nothing about how a file is shown. */
const isGenericMime = (type: string) => ['', 'application/octet-stream'].includes(normalizeMimeType(type))

/** 预览、下载、交给系统应用打开的那个文件:名字、类型、大小,和字节从哪来(消息附件或历史「文件」页)。 */
export type PreviewFile = Pick<ParsedAttachment, 'kind' | 'fileName' | 'mimeType' | 'sizeBytes' | 'source' | 'fileMetadata'> & { document?: boolean }

/**
 * A file supplied directly by the opener, such as a workspace file or a draft attachment.
 * The opener supplies its bytes and any actions specific to its source.
 */
export interface HostedPreviewSource {
  kind: 'hosted'
  /** The bytes' identity: changing it reads them again. */
  key: string
  read: (progress?: FileProgress) => Promise<Blob>
  registerHtml?: (documentHtml: string) => Promise<HtmlPreviewRegistration>
  quote?: (selection: FileViewerSelection | null) => Promise<void>
  /** Its text's selection menu (FileSelectionMenu). */
  selectable?: FileTextSelection
  /** A session's HTML page takes comments on the page itself. */
  annotation?: { sessionId: string; path: string }
  /** The folders it is in, top first: one with `open` goes there. */
  folders?: readonly { name: string; open?: () => void }[]
  /** This file's source can be edited: the preview's Edit opens it there. */
  edit?: () => void
  /** The next step under a file it cannot draw, or could not read: never a dead end. */
  unreadableAction?: ReactNode
  /** Absent: this file has no address the system's programs can reach. */
  openExternal?: () => void
  /** The programs of this computer it opens in. */
  openIn?: readonly { key: string; label: string; open: () => void }[]
  download?: () => void
}
export type HostedPreviewFile = Omit<PreviewFile, 'source' | 'document'> & { source: HostedPreviewSource; document?: undefined }

/**
 * 预览要读的那份字节:经 lib/attachmentBytes(签名链接 + Cache Storage);条目删了就说出来。
 * shown:先显示、后核验,`acknowledged` 失败时由显示它的预览撤下;下载不走这条。progress:读到哪了(预览的进度条)。
 */
/** `sha256`: the bytes read, as the read resolved them (a miss resolves the file afresh), where that is known. */
async function previewBytes(file: PreviewFile | HostedPreviewFile, options: { shown?: true; progress?: FileProgress } = {}): Promise<{ blob: Blob; acknowledged?: Promise<void>; updatedAt?: string; sha256?: string | null }> {
  if (file.source.kind === 'hosted') return { blob: await file.source.read(options.progress) }
  // A file this device sent this run is read from here: while it uploads, and after, without downloading it back.
  const sent = file.document ? null : sentFileCopy(file.source, revisionSha(file.fileMetadata))
  if (sent) return { blob: sent, sha256: revisionSha(file.fileMetadata) }
  if (file.document && file.source.kind === 'item') {
    const { readChatFolderText } = await import('../../lib/chatFolder')
    const document = await readChatFolderText({ id: file.source.itemId })
    if (!document) throw new Error('gone')
    return { blob: new Blob([document.text], { type: file.mimeType }), updatedAt: document.updatedAt }
  }
  const bytes = await attachmentBytes(file.source, options.shown ? 'shown' : 'full', undefined, file.document ? undefined : file.fileMetadata, options.progress)
  if (bytes.status !== 'ready') throw new Error(bytes.status)
  return { ...bytes, sha256: bytes.link.sha256 }
}

/**
 * What a preview of this kind shows (`kind` from `classifyDocumentPreview`): a video, its signed link (<video> reads it in
 * ranges); anything else, its bytes — as text for what is read as text. A file gone throws `gone`. The chat's preview and
 * a peek beside an App (AppPeek) read it this one way.
 */
type PreviewRead = { content: string | ArrayBuffer | null; file?: PreviewFile | HostedPreviewFile; kind?: DocumentPreviewKind; sha256?: string | null; updatedAt?: string; binary?: boolean; text?: true; acknowledged?: Promise<void>; videoUrl?: string; expiresAt?: number; renew?: () => Promise<{ videoUrl: string; expiresAt: number }>; release?: () => Promise<void>; error?: string; retryable?: boolean; transient?: true; errorStatus?: 'gone' | 'expired' | 'missing' | 'failed' }
class OfflinePreviewRead extends Error {
  constructor(readonly holder: NonNullable<Awaited<ReturnType<typeof unreadableHolder>>>, cause: unknown) { super(holderText(holder), { cause }) }
}
type ReadProgress = { done: number; total: number; stalled?: true } | 'retrying'

/** Only the provider knows the bytes received. A signed video address, for instance, is not a whole-file download. */
function progressOf(read: ReadProgress | undefined, size: number, t: TFunction<'messaging'>) {
  if (read === 'retrying') return { loadingLabel: t('chatArea.filePreview.retrying') }
  if (!read) {
    const label = t('chatArea.filePreview.preparing')
    return { loadingLabel: size > 0 ? label + ' ' + formatAttachmentSize(size) : label }
  }
  const { done, total, stalled } = read
  // The line carrying them is stuck: said in place of "reading" until bytes flow again.
  const label = t(stalled ? 'chatArea.filePreview.stalled' : 'chatArea.filePreview.loading')
  const bytes = formatAttachmentSize(done)
  return total > 0
    ? { loadingLabel: label + ' ' + bytes + ' / ' + formatAttachmentSize(total), loadingFraction: done / total }
    : { loadingLabel: label + ' ' + bytes }
}

const previewErrorKey = {
  gone: 'attachmentView.fileGone', expired: 'attachmentView.fileExpired',
  missing: 'attachmentView.fileMissing', failed: 'attachmentView.fileUnavailable',
} as const

function unavailableReason(error: unknown, status: number | undefined, t: TFunction<'messaging'>) {
  if (status !== undefined && status >= 500 && status < 600) return t('chatArea.filePreview.serviceUnavailable')
  // @@@offline-now: this computer is offline (its system says so): said as such, and read again once it is back.
  if ((error as { code?: unknown } | null)?.code === 'OFFLINE') return t('chatArea.filePreview.offline')
  if (isTransientFileReadError(error)) return t('chatArea.filePreview.interrupted')
  return t(previewErrorKey.failed)
}

/** A used-up transfer allowance (`@@@transfer-full`): said as that, with nothing to read again (it asks into the same refusal). */
function failureOf(error: unknown, t: TFunction<'messaging'>): PreviewRead {
  const full = transferBudgetText(error)
  return full ? { content: null, errorStatus: 'failed', retryable: false, error: full } : refusalOf(error, t)
}

function refusalOf(error: unknown, t: TFunction<'messaging'>): PreviewRead {
  if (error instanceof FileReadRevokedError && (error.reason === 'access' || error.reason === 'revision')) return { content: null, errorStatus: 'failed', error: t(error.reason === 'access' ? 'attachmentView.fileNoAccess' : 'attachmentView.fileUpdated') }
  // The same bytes come again on a retry: not retryable.
  if (isFileIntegrityError(error)) return { content: null, errorStatus: 'failed', retryable: false, error: t('attachmentView.fileIntegrity') }
  // The machine the file is on runs a Gugu server too old for how this desktop reads its files: only updating it helps.
  if ((error as { code?: unknown } | null)?.code === 'server_outdated') return { content: null, errorStatus: 'failed', retryable: false, error: t('attachmentView.fileServerOutdated') }
  const errorStatus = error instanceof Error && (error.message === 'gone' || error.message === 'expired' || error.message === 'missing') ? error.message : 'failed'
  const status = (error as { status?: number } | null)?.status
  const retryable = errorStatus === 'failed' && !(status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429)
  const reason = retryable ? unavailableReason(error, status, t) : t(previewErrorKey[errorStatus])
  // `transient`: the line or a busy server failed it (the file reads' own rule), so the link coming back may let it through.
  return { content: null, errorStatus, retryable, error: reason, ...(retryable && isTransientFileReadError(error) ? { transient: true as const } : {}) }
}
/** A failed read as the reader is told it, and the one log line of it (name and code; never the server's prose). */
function previewFailure(error: unknown, t: TFunction<'messaging'>): PreviewRead {
  const read = failureOf(error, t)
  const said = messageForUser(error, { fallback: read.error!, scope: 'chat/file-open' })
  // A failure the line caused is said by the preview, the same on every host: a fetch the page made itself fails as
  // "Failed to fetch" (said generically there), one desktop main made as a FileDownloadFailure.
  return { ...read, error: read.transient ? read.error : said }
}
/** Only a server refusal takes already shown bytes down; a network/5xx failure says nothing about them. */
function previewRefusal(error: unknown): Error | null {
  if (isFileReadRefusal(error)) return error as Error
  const status = (error as { status?: number } | null)?.status
  if (status === 401 || status === 403) return new FileReadRevokedError('access')
  return error instanceof Error && ['gone', 'expired', 'missing'].includes(error.message) ? error : null
}
function metadataRefusal(metadata: FileMetadata | undefined, error: Error | null): Error | null {
  if (metadata?.status === 'gone' || metadata?.status === 'expired') return new FileReadRevokedError(metadata.status)
  if (metadata?.status === 'missing') return new MissingFileObjectError()
  return previewRefusal(error)
}
/** MediaError.MEDIA_ERR_NETWORK: a <video> whose ranges stopped coming. */
const MEDIA_ERR_NETWORK = 2
/** MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED: no source it could load (a format it cannot play, or a load that got nothing). */
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4
/** HTMLMediaElement.HAVE_METADATA: its duration and place are known. */
const HAVE_METADATA = 1
/** HTMLMediaElement.HAVE_FUTURE_DATA: it has more than the frame it shows. */
const HAVE_FUTURE_DATA = 3
/**
 * @@@video-line - a <video> reading its ranges over a line that dropped stops (MEDIA_ERR_NETWORK) with its link still
 * valid: that is the line's failure, said as one and read again on the link's return, from where it stopped. So is a load
 * of a signed link that got nothing (MEDIA_ERR_SRC_NOT_SUPPORTED) while the line was down or broke since that load began
 * (`mark`): the element reloads from byte 0 after a renewed link, and offline that load fails as "no source". A video on
 * this machine (no link to renew) asks no line: its "no source" is its format.
 */
function videoLineFailed(video: HTMLVideoElement, signed: boolean, mark: { breaks: number; down: boolean }): boolean {
  const code = video.error?.code
  if (code === MEDIA_ERR_NETWORK) return true
  return code === MEDIA_ERR_SRC_NOT_SUPPORTED && signed && (link.state() === 'down' || mark.down || link.breaks() !== mark.breaks)
}
/** A read's video link that expired and can be renewed; its expiry is on the backend's clock (`@@@server-clock`). */
const leaseExpired = (row: PreviewRead | null | undefined): row is PreviewRead & { renew: NonNullable<PreviewRead['renew']> } =>
  !!row?.renew && serverNow() >= (row.expiresAt ?? Infinity)

async function readPreview(file: PreviewFile | HostedPreviewFile, kind: DocumentPreviewKind, progress?: FileProgress): Promise<PreviewRead> {
  // A video whose bytes are on this machine (held, sent from here, or kept from an earlier open) plays from their address;
  // one only in the object store, from its signed link. One kept on another machine is read whole, with its progress.
  if (kind === 'video' && file.source.kind !== 'hosted' && !file.document && !sentFileCopy(file.source, revisionSha(file.fileMetadata))) {
    const address = await videoAddress(file.source)
    if (address) return { content: null, ...address }
  }
  const { blob, acknowledged, updatedAt, sha256 } = await previewBytes(file, { shown: true, progress })
  if (kind === 'image' || kind === 'video') {
    const url = URL.createObjectURL(blob), release = async () => URL.revokeObjectURL(url)
    return kind === 'video' ? { content: null, videoUrl: url, expiresAt: Infinity, acknowledged, release, sha256 } : { content: url, acknowledged, release, sha256 }
  }
  // A `.ts` / `.mts` is TypeScript or a recording whatever type it was stored with; only its bytes tell. A recording is shown
  // like any video this preview cannot play.
  if (kind === 'text' && await isMpegTsVideo(file.fileName, blob)) return { content: null, binary: true, acknowledged, sha256 }
  if (kind === 'unsupported') {
    const text = unknownFileText(await blob.arrayBuffer())
    return text === null ? { content: null, binary: true, acknowledged, sha256 } : { content: text, text: true, acknowledged, sha256 }
  }
  return { content: kind === 'text' || kind === 'markdown' || kind === 'html' ? await blob.text() : await blob.arrayBuffer(), acknowledged, updatedAt, sha256 }
}

/** The host's preview wherever a file opens: messages, the chat's folder and an App's peek. */
export function MessageFilePreview({ file: openedFile, mobile = false, fill = false, tabbed = false, readOnly = false, chatId, message, onForward, onShowInFolder, onBack, onClose }: { file: PreviewFile | HostedPreviewFile; mobile?: boolean; fill?: boolean; tabbed?: boolean; readOnly?: boolean; chatId?: string; message?: MessageItem; onForward?: (message: MessageItem) => void; onShowInFolder?: () => void; onBack?: () => void; onClose: () => void }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  // A folder file is shown as it is now: when it changes, the preview reads it again in place.
  const currentId = openedFile.source.kind === 'item' ? openedFile.source.itemId : null
  const resource = openedFile.source.kind === 'hosted' ? openedFile.source.key : sourceKeyOf(openedFile.source)
  const shownResource = useRef(resource)
  // A retry has no result to show, but unlike the first read it must keep following the current revision.
  const [result, setRead] = useState<PreviewRead | 'rereading' | null>(null)
  const read = result === 'rereading' ? null : result
  const latest = useReplica(chatFileMetadata, currentId ? [currentId] : null)
  const fetchingMetadata = useReplicaFetching(chatFileMetadata, currentId ? [currentId] : null)
  const metadata = valueOf(latest)
  // @@@cold-open - the first read starts with the opener's file (local-first), even if a newer metadata read is already
  // available. An opener that knew only the message's envelope may have the wrong type: an envelope carries its bytes'
  // type, which another name with the same bytes may have set (a shared `clip.MP4` whose bytes were first `earlier.txt`
  // says text/plain). When that type and the file's name disagree on how it is shown, the first read waits for the file's
  // own answer while one can come (online, react-query's line; offline the opener's file is read), at most
  // COLD_OPEN_TYPE_WAIT_MS. Only a specific type in that answer is taken: a generic one says no more than the envelope,
  // and the opener's file is read (a generic `clip.MP4` read as a video would be refused before any byte).
  const byName = classifyDocumentPreview({ fileName: openedFile.fileName, mimeType: '' })
  const coldOpen = currentId !== null && openedFile.fileMetadata?.status !== 'ready' && byName !== 'unsupported' && byName !== classifyDocumentPreview(openedFile)
  const typed = metadata?.status === 'ready' && !isGenericMime(metadata.revision.content_type)
  const revision = (result !== null || (coldOpen && typed)) && shownResource.current === resource && metadata?.status === 'ready' ? metadata.revision : null
  const online = useSyncExternalStore(onlineManager.subscribe.bind(onlineManager), () => onlineManager.isOnline())
  const [typeWaitOver, setTypeWaitOver] = useState<string | null>(null)
  const waitingForType = coldOpen && result === null && latest.state === 'unknown' && online && typeWaitOver !== resource
  useEffect(() => {
    if (!waitingForType) return
    const over = setTimeout(() => setTypeWaitOver(resource), COLD_OPEN_TYPE_WAIT_MS)
    return () => clearTimeout(over)
  }, [waitingForType, resource])
  const latestFailure = refreshFailure(latest)
  const refusal = useMemo(() => metadataRefusal(metadata, latestFailure), [latestFailure, metadata])
  const readingFile = currentId && revision ? { ...openedFile, fileName: revision.file_name, mimeType: revision.content_type, sizeBytes: revision.size_bytes, fileMetadata: metadata,
    source: { kind: 'item' as const, itemId: currentId } } : openedFile
  // Actions continue to name the bytes on screen while a replacement is being read, or could not be read.
  const file = shownResource.current === resource ? read?.file ?? readingFile : openedFile
  // A generic type in the answer never chooses how the file is shown, on the first read or after it, with its name or a new
  // one (a `clip.MP4` renamed `notes.pdf` and still generic is the same text). The same bytes keep the kind they were last
  // shown as (a PDF refreshed as octet-stream stays a PDF), by the digest the read received, not the projection
  // that chose its first viewer; bytes never shown take the opener's. Name and freshness are
  // taken. What is on screen keeps the kind it was read as.
  const shownSameBytes = read?.kind !== undefined && revision && read.sha256 != null && read.sha256 === revision.sha256 ? read.kind : undefined
  const readingKind = revision && isGenericMime(revision.content_type) ? shownSameBytes ?? classifyDocumentPreview(openedFile) : classifyDocumentPreview(readingFile)
  const kind = shownResource.current !== resource ? classifyDocumentPreview(openedFile) : read?.kind ?? readingKind
  // A type with no preview, of a known small size, is read once: its bytes may be text (.log, .conf, none).
  const readsUnknown = readingKind === 'unsupported' && readingFile.sizeBytes > 0 && readingFile.sizeBytes <= UNKNOWN_TEXT_MAX_BYTES
  const key = file.source.kind === 'hosted' ? file.source.key : sourceKeyOf(file.source)
  const readKey = readingFile.source.kind === 'hosted' ? readingFile.source.key : sourceKeyOf(readingFile.source)
  // The file's stamp (or, without one, its bytes) names its content: a change of either is read again.
  const initialStamp = useRef<{ resource: string; stamp?: string | null }>({ resource })
  if (initialStamp.current.resource !== resource) initialStamp.current = { resource }
  const stamp = revision?.updated_at ?? revision?.sha256
  if (initialStamp.current.stamp === undefined) {
    const opened = openedFile.fileMetadata
    initialStamp.current.stamp = (shownResource.current === resource ? read?.updatedAt : undefined) ?? (opened?.status === 'ready' ? opened.revision.updated_at ?? opened.revision.sha256 : undefined)
    // Neither the read nor the opener named it: the first record seen after the read names what is shown.
    if (initialStamp.current.stamp === undefined && revision) initialStamp.current.stamp = stamp
  }
  const contentRevision = stamp === initialStamp.current.stamp ? undefined : stamp
  const desiredRead = JSON.stringify([readKey, contentRevision, readingKind])
  const failedRefresh = useRef<string | null>(null)
  const [refreshAttempt, setRefreshAttempt] = useState(0)
  useEffect(() => {
    if (fetchingMetadata || latest.state !== 'value' || latest.error || !failedRefresh.current) return
    const retry = failedRefresh.current === desiredRead
    failedRefresh.current = null
    if (retry) setRefreshAttempt(n => n + 1)
  }, [fetchingMetadata, latest, desiredRead])
  const shownRelease = useRef<PreviewRead['release']>(undefined)
  useEffect(() => () => { void shownRelease.current?.() }, [])
  const [attempt, setAttempt] = useState(0)
  const hostedQuote = file.source.kind === 'hosted' ? file.source.quote : undefined
  const canQuote = !readOnly && (file.source.kind === 'item' || !!hostedQuote || !!message)
  const activeKey = useRef(key)
  const viewerRef = useRef<HTMLElement>(null)
  useEffect(() => {
    activeKey.current = key
    if (!canQuote || !viewerRef.current) return
    return bindFileViewerMenu(viewerRef.current, () => ({
      resource: file.source.kind === 'item' ? { kind: 'file', target: { kind: 'file', itemId: file.source.itemId } } : undefined,
      quote: async (selection) => {
        if (hostedQuote) return hostedQuote(selection)
        if (file.source.kind === 'item') return quoteChatFile(file.source.itemId, selection)
        const { UI_EVENTS } = await import('@/lib/uiEvents')
        window.dispatchEvent(new CustomEvent(UI_EVENTS.quoteMessage, { detail: { messageId: message!.id, source: message, senderName: file.fileName, content: selection ? selectedTextQuote(selection) : file.fileName } }))
      },
    }), (error) => toast(messageForUser(error, { fallback: t('linkPill.fileUnavailable'), scope: 'file-preview/menu' }), 'error'))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- source identity retains the menu snapshot across unrelated renders
  }, [key, file.fileName, message?.id, kind, mobile, toast, canQuote, attempt])
  const [progress, setProgress] = useState<ReadProgress>()
  /** The read has taken long enough to say so (READING_SAID_AFTER_MS); bytes already on this machine come before it. */
  const [slow, setSlow] = useState(false)
  // A chat folder's HTML document is given its folder: the files its page names beside it are shown (preview-protocol).
  const [besideOffline, setBesideOffline] = useState<{ machine: string; deviceId: string } | null>(null)
  // The machine a failed read waits for: when the device list sees it go from off to on, the file is read again by itself.
  const [waitingFor, setWaitingFor] = useState<{ deviceId: string; itemId?: string } | null>(null)
  const readAgain = () => {
    if (refusal && latest.state !== 'unknown') void latest.retry?.()
    else setAttempt(n => n + 1)
  }
  useHolderBack(waitingFor, () => { setWaitingFor(null); setBesideOffline(null); setAttempt((n) => n + 1) })
  /** A failure the line caused is said (the read's, or a shown video's renewal): the link's next return reads again. */
  const waitingOnLine = useRef(false)
  /**
   * The line as the video's current load began (a read, a renewed link) or last loaded: how many breaks, and whether it
   * was down. A load of a signed link that got nothing is the line's only if the line broke or was down since then (❌ a
   * version that played before: a new answer may be bytes no player plays; ❌ `unknown`: no request was refused).
   */
  const loadMark = useRef({ breaks: 0, down: false })
  const markLoad = () => { loadMark.current = { breaks: link.breaks(), down: link.state() === 'down' } }
  /**
   * The link's returns this preview has read again for: each return is spent once. A read spends the returns before it; a
   * line failure after an unspent return (it came back while that load ran, whatever loaded since) reads again at once.
   */
  const spentReturns = useRef(0)
  /** The video element on screen, for the link's return to find one stuck on a line that died without a word. */
  const shownVideo = useRef<HTMLVideoElement | null>(null)
  /**
   * Where a streamed video stopped on a load that got nothing (MEDIA_ERR_SRC_NOT_SUPPORTED) the line cannot be told from
   * (it began while the link was only in doubt): said as unavailable, and read again once on the link's next return. On a
   * line that stays up it stays said: no return comes.
   */
  const unclearStop = useRef<number | null>(null)
  /** Where a video the line stopped was: the next video of the same file plays on from there, once (`onVideoLoaded`). */
  const [videoStartAt, setVideoStartAt] = useState<{ at: number; play: boolean }>()
  /**
   * Whether the person has this file's video playing: the last `play` or `pause` of an element with no error, kept across
   * renewals and reads again. ❌ a pause of an element that failed; ❌ a snapshot at a renewal's start (a play or pause
   * pressed while it renews counts). A video read again from its stop plays on only if it was playing.
   */
  const videoPlaying = useRef(true)
  const stopAt = (at: number) => setVideoStartAt({ at, play: videoPlaying.current })
  /** How many times the link came back during this read: a renewal compares it with its start (`@@@link-back`). */
  const linkReturns = useRef(0)
  /** The read on screen, for a renewal that ends after a newer read replaced the one it renewed. */
  const shownRead = useRef(read)
  shownRead.current = read
  const itemId = file.source.kind === 'item' ? file.source.itemId : null
  const at = useFilePlace(itemId)
  const hostedHtml = file.source.kind === 'hosted' ? file.source.registerHtml : undefined
  const registerHtml = useMemo(() => {
    if (hostedHtml) return hostedHtml
    if (itemId === null) return undefined
    const style = getComputedStyle(document.documentElement)
    return chatFolderPreview(itemId, {
      unavailable: t('attachmentView.besideUnavailable'),
      outside: t('attachmentView.besideOutside'),
      offline: t('attachmentView.besideOffline'),
      palette: { surface: style.getPropertyValue('--bg-secondary').trim(), border: style.getPropertyValue('--border-strong').trim(), text: style.getPropertyValue('--text-secondary').trim() },
    }, (holder) => { setBesideOffline(holder); setWaitingFor(holder) })
  }, [hostedHtml, itemId, t])
  useEffect(() => {
    let live = true
    failedRefresh.current = null
    // Keep the same viewer mounted while its next revision loads: HTML restores its scroll in place.
    if (!currentId || shownResource.current !== resource) {
      if (shownResource.current !== resource) { setVideoStartAt(undefined); videoPlaying.current = true }
      setRead(null)
      void shownRelease.current?.(); shownRelease.current = undefined
    } else if (read?.error) setRead('rereading')
    shownResource.current = resource
    setProgress(undefined)
    setSlow(false)
    const saying = setTimeout(() => { if (live) setSlow(true) }, READING_SAID_AFTER_MS)
    // A cold open's first read starts with the file's own answer (`@@@cold-open`); until then it is only being prepared.
    if (waitingForType) return () => { live = false; clearTimeout(saying) }
    const source = readingFile.source
    // @@@link-back - one listener for this read and what it says, from its start to the next read: no timer guesses when.
    // A return while the transfer still spends its retries is marked (`backWhileReading`); once a failure the line caused is
    // said (`waitingOnLine`: the read's, or a shown video's renewal), the next return reads it again. No moment goes unheard.
    let backWhileReading = false
    waitingOnLine.current = false
    markLoad()
    spentReturns.current = linkReturns.current
    unclearStop.current = null
    const stopBack = source.kind === 'hosted' ? () => undefined
      : onFileReadsBack(() => {
        if (!live) return
        linkReturns.current += 1
        if (waitingOnLine.current) { waitingOnLine.current = false; setAttempt((n) => n + 1) }
        else if (stuckOnLine()) readOnFromStop(shownVideo.current!)
        else if (unclearStop.current !== null) { stopAt(unclearStop.current); setAttempt((n) => n + 1) }
        else backWhileReading = true
      })
    // A read that lands after the preview closed is released below; a failure then is not read again.
    if (refusal) { void shownRelease.current?.(); shownRelease.current = undefined; setRead(previewFailure(refusal, t)) }
    else if (readingKind !== 'unsupported' || readsUnknown) void readOnce(async () => {
      // Sibling chunks can finish after a failed attempt, even while its replacement is reading.
      let reading = true
      try {
        return await readPreview(readingFile, readingKind, (done, total, stalled) => {
          if (live && reading) setProgress({ done, total, stalled })
        }).finally(() => { reading = false })
      } catch (error) {
        if (!live) throw error
        // Where the file is kept is the backend's answer: a line to it not proven up (this computer offline, or the socket fell
        // and nothing answered since) would only spend a second retry budget asking, so the line's failure is said as it is.
        const lineDown = isDownloadConnectionError(error) && link.state() !== 'up'
        const holder = source.kind === 'item' && !lineDown ? await unreadableHolder(source.itemId) : null
        if (holder) throw new OfflinePreviewRead(holder, error)
        throw error
      }
    }, { retry: (failures, error) => {
      // @@@one-retry-layer - a chat file's reads already read again past a dropped line or a busy server, inside the transfer
      // (retryFileDownload): what reaches here is its last word, said at once; the preview reads it again when the link is
      // back (below). Only a file its opener hosts (another machine's workspace) has no layer below this one.
      if (!live || source.kind !== 'hosted' || failures >= 3 || error instanceof OfflinePreviewRead || !failureOf(error, t).retryable) return false
      setProgress('retrying')
      return true
    } }).then(
      (done) => {
        // Shown before the server acknowledged the read: a refusal takes it down and says why. Offline or a timeout says
        // nothing about the bytes: they stay.
        done.acknowledged?.catch((error: unknown) => {
          if (!live) return
          if (!isFileReadRefusal(error)) { fileOpenLog.warn({ error }, 'read acknowledgement did not arrive; the shown bytes stay'); return }
          void shownRelease.current?.(); shownRelease.current = undefined; setRead(previewFailure(error, t))
        })
        if (!live) { void done.release?.(); return }
        void shownRelease.current?.(); shownRelease.current = done.release
        setRead({ ...done, file: readingFile, kind: readingKind })
      },
      (error: unknown) => {
        if (!live) return
        if (currentId && read && !read.error && !previewRefusal(error)) {
          failedRefresh.current = desiredRead
          fileOpenLog.warn({ error }, 'replacement could not be read; the shown bytes stay')
          return
        }
        // An unknown type that could not be read stays what it was before reading: no preview.
        if (readingKind === 'unsupported') { setRead({ content: null, binary: true }); return }
        // Only while the link is still up: one that came back and broke again during the read waits for its next return.
        if (backWhileReading && link.state() === 'up' && !(error instanceof OfflinePreviewRead) && failureOf(error, t).transient) { setAttempt((n) => n + 1); return }
        // The read already checked the holder afresh. A closed preview must not start another metadata read after sign-out.
        const offline = error instanceof OfflinePreviewRead ? error.holder : null
        setWaitingFor(offline)
        const failure = offline !== null ? { content: null, errorStatus: 'failed' as const, error: holderText(offline) } : previewFailure(previewRefusal(error) ?? error, t)
        waitingOnLine.current = offline === null && failure.transient === true
        setRead(failure)
      },
    )
    return () => { live = false; clearTimeout(saying); stopBack() }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- source and the current record identify the bytes; attempt reads them again
  }, [readKey, resource, contentRevision, refusal, currentId, readingKind, readingFile.document, message?.id, message?.chat_id, t, attempt, refreshAttempt, waitingForType])
  // @@@video-silent-line - a phone's line that drops mid-range may hang without an error: the <video> only waits at the
  // end of what it has, and its range retries later carry an expired link. Offline, that wait is said as the line's stop;
  // on the link's return a streamed video still waiting (or never told) is read again, with a fresh link, from its stop.
  const streamed = () => !!shownRead.current?.renew
  const stuckOnLine = () => {
    const video = shownVideo.current
    return !!video?.isConnected && streamed() && !video.paused && !video.ended && video.readyState < HAVE_FUTURE_DATA
  }
  const readOnFromStop = (video: HTMLVideoElement) => {
    spentReturns.current = linkReturns.current
    videoPlaying.current = true // stuck: it was playing
    stopAt(video.currentTime)
    setAttempt((n) => n + 1)
  }
  const videoPlayed = (video: HTMLVideoElement, playing: boolean) => {
    if (playing) { videoPlaying.current = true; return }
    // A pause counts unless the element failed (its error is the browser's stop, not the person's). A source swap fires
    // no pause; one pressed before the new source loaded anything is the person's too.
    if (!video.error) videoPlaying.current = false
  }
  const videoWaiting = (video: HTMLVideoElement) => {
    shownVideo.current = video
    // A wait queued behind a pause (or the end) is no stop of the line's: a paused video stays paused, and is not replaced.
    if (!streamed() || link.state() !== 'down' || video.paused || video.ended) return
    const current = shownRead.current
    videoPlaying.current = true // waiting, not paused: it was playing
    stopAt(video.currentTime)
    waitingOnLine.current = true
    setRead(row => row === current ? { ...row, ...previewFailure(Object.assign(new Error('video stream waits offline'), { code: 'OFFLINE' }), t) } : row)
  }
  const renewVideo = async (video: HTMLVideoElement) => {
    const current = read
    if (video.dataset.renewing) return
    // A video that stopped before its first frame's place was known (no metadata yet) is still where it was to start.
    const stoppedAt = video.readyState < HAVE_METADATA ? videoStartAt?.at ?? video.currentTime : video.currentTime
    const fail = (error?: unknown) => {
      // A newer read replaced the one renewed: this renewal says nothing and restarts nothing.
      if (shownRead.current !== current) return
      const failure = previewFailure(error, t)
      // A renewal the line failed is read again on the link's return, as a read the line failed is (`@@@link-back`); a
      // return this preview has not read again for yet (`spentReturns`: it came back while that load ran) is not heard
      // again, so the read starts now, once for that return.
      if (failure.transient && file.source.kind !== 'hosted') {
        // Read again, it plays on from where this stop found it (each stop its own place: ❌ an earlier one's, ❌ 0).
        stopAt(stoppedAt)
        if (linkReturns.current !== spentReturns.current && link.state() === 'up') { spentReturns.current = linkReturns.current; setAttempt((n) => n + 1); return }
        waitingOnLine.current = true
      }
      setRead(row => row === current ? { ...row, ...failure } : row)
    }
    const signed = !!current?.renew
    if (!leaseExpired(current) && videoLineFailed(video, signed, loadMark.current)) {
      fail(Object.assign(new Error('video stream failed'), { code: link.state() === 'down' ? 'OFFLINE' : 'NETWORK_ERROR' }))
      return
    }
    if (!leaseExpired(current)) {
      if (signed && video.error?.code === MEDIA_ERR_SRC_NOT_SUPPORTED) unclearStop.current = stoppedAt
      fail(); return
    }
    video.dataset.renewing = 'true'
    const time = stoppedAt
    try {
      const next = await current.renew()
      // A newer read replaced the one renewed (another file, a read again): its answer moves nothing.
      if (shownRead.current !== current) return
      // Its place until the renewed link loads: a load that fails first plays on from there too (❌ 0). The line as the
      // renewed load begins is its mark.
      stopAt(time)
      markLoad()
      video.addEventListener('loadedmetadata', () => { video.currentTime = time; if (videoPlaying.current) void Promise.resolve(video.play()).catch(fail) }, { once: true })
      setRead(row => row === current ? { ...row, ...next } : row)
    } catch (error) { fail(error) } finally { delete video.dataset.renewing }
  }
  const missing = read?.errorStatus === 'missing'
  const rememberMissing = (error: unknown) => {
    const failure = previewFailure(error, t)
    if (failure.errorStatus !== 'missing') return false
    if (activeKey.current === key) setRead(failure)
    return true
  }
  const savedName = savedFileName({ name: file.fileName, contentType: file.mimeType })
  const openExternal = () => {
    if (missing) return
    if (file.source.kind === 'hosted') { file.source.openExternal?.(); return }
    const chat = chatId ?? message?.chat_id
    void openAttachmentInSystemApp(file.source, savedName, chat && chatDisplayName(chat)).catch((error: unknown) => {
      if (rememberMissing(error)) return
      fileOpenLog.error({ error }, 'system app handoff failed')
      toast(t('chatArea.downloadFailed'), 'error', messageForUser(error))
    })
  }
  const download = () => {
    if (missing) return
    if (file.source.kind === 'hosted' && file.source.download) { file.source.download(); return }
    // A chat's file is saved the one way a message's Download saves it (main, from this machine's copy, on the desktop);
    // what is only here (a copy this device is sending, a folder document's text) is saved from the page.
    void (file.source.kind === 'hosted' || file.document || sentFileCopy(file.source, revisionSha(file.fileMetadata)) ? previewBytes(file).then(({ blob }) => downloadBlob(blob, savedName)) : downloadAttachment(file.source, savedName)).catch((error: unknown) => {
      if (rememberMissing(error)) return
      fileOpenLog.error({ error }, 'preview file download failed'); toast(t('chatArea.downloadFailed'), 'error', messageForUser(error))
    })
  }
  const actions = messageActionItems({ isRetracted: !!message?.retracted_at, content: message?.content ?? null, onForward: !readOnly && message && onForward ? () => onForward(message) : undefined, onDownload: missing ? undefined : download, onShowInFolder }, t)
  // The opener's programs as it names them now: they can arrive after the bytes (the system's list is asked as the file opens).
  if (openedFile.source.kind === 'hosted' && !missing) for (const app of openedFile.source.openIn ?? []) actions.push({ key: `open-in-${app.key}`, icon: SquareArrowRight, label: app.label, onSelect: app.open })
  const connection = besideOffline ? <ConnectionStatus state="device_offline" subject={besideOffline.machine || t('attachmentView.holderMachine')} testId="message-file-preview-connection" /> : undefined
  // `key`: a read again (the machine back) gives the HTML preview a new registration, so its files are asked for again.
  const shown = read?.binary ? 'unsupported' : read?.text ? 'text' : kind
  const conversationChat = chatId ?? message?.chat_id
  // A picture drawn in a tab (an agent's open) is clicked into the image viewer, where a person's own open of a picture goes.
  const openInViewer = () => {
    if (file.source.kind === 'hosted') { const { read: readBytes } = file.source; void openViewerFromClick([workingCopyImageItem(file.fileName, () => readBytes())], 0); return }
    openAttachmentImage(file.source, file.fileName, message ? { chatId: message.chat_id, messageId: message.id } : undefined)
  }
  const hostedSelectable = file.source.kind === 'hosted' ? file.source.selectable : undefined
  const selectable = useMemo((): FileTextSelection | undefined => {
    if (readOnly) return undefined
    if (hostedSelectable) return hostedSelectable
    if (!itemId || !conversationChat) return undefined
    const conversation = { kind: 'chat' as const, chatId: conversationChat }
    return {
      conversation,
      file: { name: file.fileName, target: groupFileLink(itemId) },
      cite: (cite) => citeIntoConversation(conversation, cite),
      sends: true,
    }
  }, [readOnly, hostedSelectable, itemId, conversationChat, file.fileName])
  return <MessageFilePreviewPanel selectable={selectable} key={attempt} {...(file.source.kind === 'hosted' ? { folders: file.source.folders, annotation: readOnly ? undefined : file.source.annotation, unreadableAction: file.source.unreadableAction, ...(file.source.edit ? { onEdit: file.source.edit } : {}) } : {})} {...(shown === 'image' ? { onOpenImage: openInViewer } : {})} connection={connection} onReadAgain={read?.retryable && !waitingFor && file.source.kind !== 'hosted' ? readAgain : undefined} registerHtml={registerHtml} at={at} viewerRef={canQuote ? viewerRef : undefined} fill={fill} tabbed={tabbed} mobile={mobile} file={file} kind={shown} content={read?.content ?? null} videoUrl={read?.videoUrl} videoStartAt={videoStartAt} onVideoLoaded={(video) => { shownVideo.current = video; markLoad(); setVideoStartAt(undefined) }} onVideoWaiting={videoWaiting} onVideoPlay={videoPlayed} onVideoError={renewVideo} loading={(kind !== 'unsupported' || readsUnknown) && read === null} loadingQuiet={!slow && !progress} {...progressOf(progress, file.sizeBytes, t)} error={read?.error} onBack={onBack} onClose={onClose} actions={actions} onOpenExternal={missing || file.document || (file.source.kind === 'url' && file.source.url.startsWith('blob:')) || (file.source.kind === 'hosted' ? !file.source.openExternal : shown === 'unsupported' || !platform.capabilities.externalFileOpen) ? undefined : openExternal} />
}
