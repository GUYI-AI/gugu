import { SquareArrowRight } from '@/lib/icons'
import { ConnectionStatus } from '@/components/connection/ConnectionStatus'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { messageActionItems } from './messageActionItems'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { readOnce, refreshFailure, useReplica, useReplicaFetching, valueOf } from '../../lib/replica'
import { chatFileMetadata } from '../../lib/fileMetadataReplica'
import { bindFileViewerMenu } from '../preview/file-viewer-menu'
import { quoteChatFile, selectedTextQuote } from '../preview/quote-preview-file'
import { isMpegTsVideo, type ParsedAttachment } from '@gugu/core/shared/ui/attachmentModels'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { downloadBlob } from '../../lib/download'
import { attachmentBytes, attachmentPreview, downloadAttachment, localAttachmentUrl, openAttachmentInSystemApp, sourceKeyOf } from '../../lib/attachmentBytes'
import { sentFileCopy } from '../../lib/sentFileCopies'
import { FileReadRevokedError, MissingFileObjectError, isFileIntegrityError, isFileReadRefusal, type FileMetadata, type FileProgress } from '@gugu/core/shared/fileResolver'
import { rendererLogger } from '../../lib/log'
import { holderText, unreadableHolder, useHolderBack } from '../../lib/fileHost'
import { messageForUser } from '../../lib/userFacingError'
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
 * "Reading file…" is said once a read has taken this long, or as soon as its bytes are coming over the network (progress):
 * a version already on this machine (@@@local-first) is shown without it.
 */
const READING_SAID_AFTER_MS = 500

/** 预览、下载、交给系统应用打开的那个文件:名字、类型、大小,和字节从哪来(消息附件或历史「文件」页)。 */
export type PreviewFile = Pick<ParsedAttachment, 'kind' | 'fileName' | 'mimeType' | 'sizeBytes' | 'source' | 'fileMetadata'> & {
  document?: boolean
  /** A current file, rather than the immutable version in source used to read its bytes. */
  followLatest?: boolean
}

/**
 * A file supplied directly by the opener, such as a workspace file or a draft attachment.
 * The opener supplies its bytes and any actions specific to its source.
 */
export interface HostedPreviewSource {
  kind: 'hosted'
  /** The bytes' identity: changing it reads them again. */
  key: string
  read: () => Promise<Blob>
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
async function previewBytes(file: PreviewFile | HostedPreviewFile, options: { shown?: true; progress?: FileProgress } = {}): Promise<{ blob: Blob; acknowledged?: Promise<void>; updatedAt?: string }> {
  if (file.source.kind === 'hosted') return { blob: await file.source.read() }
  // A file this device sent this run is read from here: while it uploads, and after, without downloading it back.
  const sent = file.document ? null : sentFileCopy(file.source)
  if (sent) return { blob: sent }
  if (file.document && file.source.kind === 'item') {
    const { readChatFolderText } = await import('../../lib/chatFolder')
    const document = await readChatFolderText({ id: file.source.itemId })
    if (!document) throw new Error('gone')
    return { blob: new Blob([document.text], { type: file.mimeType }), updatedAt: document.updatedAt }
  }
  const bytes = await attachmentBytes(file.source, options.shown ? 'shown' : 'full', undefined, file.document ? undefined : file.fileMetadata, options.progress)
  if (bytes.status !== 'ready') throw new Error(bytes.status)
  return bytes
}

/**
 * What a preview of this kind shows (`kind` from `classifyDocumentPreview`): a video, its signed link (<video> reads it in
 * ranges); anything else, its bytes — as text for what is read as text. A file gone throws `gone`. The chat's preview and
 * a peek beside an App (AppPeek) read it this one way.
 */
type PreviewRead = { content: string | ArrayBuffer | null; file?: PreviewFile | HostedPreviewFile; updatedAt?: string; binary?: boolean; text?: true; acknowledged?: Promise<void>; videoUrl?: string; expiresAt?: number; renew?: () => Promise<{ videoUrl: string; expiresAt: number }>; release?: () => Promise<void>; error?: string; retryable?: boolean; errorStatus?: 'gone' | 'expired' | 'missing' | 'failed' }
class OfflinePreviewRead extends Error {
  constructor(readonly holder: NonNullable<Awaited<ReturnType<typeof unreadableHolder>>>, cause: unknown) { super(holderText(holder), { cause }) }
}
function previewFailure(error: unknown, t: TFunction<'messaging'>): PreviewRead {
  if (error instanceof FileReadRevokedError && (error.reason === 'access' || error.reason === 'revision')) return { content: null, errorStatus: 'failed', error: t(error.reason === 'access' ? 'attachmentView.fileNoAccess' : 'attachmentView.fileUpdated') }
  // The same bytes come again on a retry: not retryable.
  if (isFileIntegrityError(error)) return { content: null, errorStatus: 'failed', retryable: false, error: t('attachmentView.fileIntegrity') }
  // The machine the file is on runs a Gugu server too old for how this desktop reads its files: only updating it helps.
  if ((error as { code?: unknown } | null)?.code === 'server_outdated') return { content: null, errorStatus: 'failed', retryable: false, error: t('attachmentView.fileServerOutdated') }
  const errorStatus = error instanceof Error && (error.message === 'gone' || error.message === 'expired' || error.message === 'missing') ? error.message : 'failed'
  const status = (error as { status?: number } | null)?.status
  const retryable = errorStatus === 'failed' && !(status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429)
  return { content: null, errorStatus, retryable, error: t(errorStatus === 'gone' ? 'attachmentView.fileGone' : errorStatus === 'expired' ? 'attachmentView.fileExpired' : errorStatus === 'missing' ? 'attachmentView.fileMissing' : 'attachmentView.fileUnavailable') }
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
async function readPreview(file: PreviewFile | HostedPreviewFile, kind: DocumentPreviewKind, progress?: FileProgress): Promise<PreviewRead> {
  // A video whose bytes are on this machine (held, sent from here, or kept from an earlier open) plays from their address;
  // one only in the object store, from its signed link. One kept on another machine is read whole, with its progress.
  if (kind === 'video' && file.source.kind !== 'hosted' && !file.document && !sentFileCopy(file.source)) {
    const preview = await attachmentPreview(file.source)
    if (preview.status !== 'ready') throw new Error(preview.status)
    const here = await localAttachmentUrl(preview.revision.sha256, preview.revision.content_type).catch(async (error: unknown) => { await preview.dispose(); throw error })
    if (here) {
      await preview.dispose()
      return { content: null, videoUrl: here.url, expiresAt: Infinity, release: here.release }
    }
    if (preview.revision.source === 'managed-object') {
      const renew = async () => {
        const content = await preview.content()
        if (content instanceof Blob) throw new Error('Expected a video link')
        return { videoUrl: content.url, expiresAt: content.expiresAt }
      }
      try { return { content: null, ...await renew(), renew, release: preview.dispose } } catch (error) { await preview.dispose(); throw error }
    }
    await preview.dispose()
  }
  const { blob, acknowledged, updatedAt } = await previewBytes(file, { shown: true, progress })
  if (kind === 'image' || kind === 'video') {
    const url = URL.createObjectURL(blob), release = async () => URL.revokeObjectURL(url)
    return kind === 'video' ? { content: null, videoUrl: url, expiresAt: Infinity, acknowledged, release } : { content: url, acknowledged, release }
  }
  // A `.ts` / `.mts` is TypeScript or a recording whatever type it was stored with; only its bytes tell. A recording is shown
  // like any video this preview cannot play.
  if (kind === 'text' && await isMpegTsVideo(file.fileName, blob)) return { content: null, binary: true, acknowledged }
  if (kind === 'unsupported') {
    const text = unknownFileText(await blob.arrayBuffer())
    return text === null ? { content: null, binary: true, acknowledged } : { content: text, text: true, acknowledged }
  }
  return { content: kind === 'text' || kind === 'markdown' || kind === 'html' ? await blob.text() : await blob.arrayBuffer(), acknowledged, updatedAt }
}

/** The host's preview wherever a file opens: messages, the chat's folder and an App's peek. */
export function MessageFilePreview({ file: openedFile, mobile = false, fill = false, tabbed = false, readOnly = false, chatId, message, onForward, onBack, onClose }: { file: PreviewFile | HostedPreviewFile; mobile?: boolean; fill?: boolean; tabbed?: boolean; readOnly?: boolean; chatId?: string; message?: MessageItem; onForward?: (message: MessageItem) => void; onBack?: () => void; onClose: () => void }) {
  const { t } = useTranslation('messaging')
  const { toast } = useToast()
  // The opener retains its current-file intent; messages and old-version links keep their named snapshot.
  const currentId = openedFile.followLatest && openedFile.source.kind === 'item' ? openedFile.source.itemId : null
  const resource = currentId ? `current:${currentId}` : openedFile.source.kind === 'hosted' ? openedFile.source.key : sourceKeyOf(openedFile.source)
  const shownResource = useRef(resource)
  const [read, setRead] = useState<PreviewRead | null>(null)
  const latest = useReplica(chatFileMetadata, currentId ? [currentId, null] : null)
  const fetchingMetadata = useReplicaFetching(chatFileMetadata, currentId ? [currentId, null] : null)
  const metadata = valueOf(latest)
  // Always start with the opener's version (local-first), even if a newer metadata read is already available.
  const revision = read !== null && shownResource.current === resource && metadata?.status === 'ready' ? metadata.revision : null
  const latestFailure = refreshFailure(latest)
  const refusal = useMemo(() => metadataRefusal(metadata, latestFailure), [latestFailure, metadata])
  const readingFile = currentId && revision ? { ...openedFile, fileName: revision.file_name, mimeType: revision.content_type, sizeBytes: revision.size_bytes, fileMetadata: metadata,
    source: { kind: 'item' as const, itemId: currentId, version: revision.version! } } : openedFile
  // Actions continue to name the bytes on screen while a replacement is being read, or could not be read.
  const file = shownResource.current === resource ? read?.file ?? readingFile : openedFile
  const kind = classifyDocumentPreview(file)
  const readingKind = classifyDocumentPreview(readingFile)
  // A type with no preview, of a known small size, is read once: its bytes may be text (.log, .conf, none).
  const readsUnknown = readingKind === 'unsupported' && readingFile.sizeBytes > 0 && readingFile.sizeBytes <= UNKNOWN_TEXT_MAX_BYTES
  const key = file.source.kind === 'hosted' ? file.source.key : sourceKeyOf(file.source)
  const readKey = readingFile.source.kind === 'hosted' ? readingFile.source.key : sourceKeyOf(readingFile.source)
  // Live text edits need not increase the history version. The current record names the content, too.
  const initialStamp = useRef<{ resource: string; stamp?: string | null }>({ resource })
  if (initialStamp.current.resource !== resource) initialStamp.current = { resource }
  const stamp = revision?.updated_at ?? revision?.sha256
  if (initialStamp.current.stamp === undefined) {
    const opened = openedFile.fileMetadata
    initialStamp.current.stamp = (shownResource.current === resource ? read?.updatedAt : undefined) ?? (opened?.status === 'ready' ? opened.revision.updated_at ?? opened.revision.sha256 : undefined)
    if (initialStamp.current.stamp === undefined && openedFile.source.kind === 'item' && revision?.version === openedFile.source.version) initialStamp.current.stamp = stamp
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
  const activeKey = useRef(key)
  const viewerRef = useRef<HTMLElement>(null)
  useEffect(() => {
    activeKey.current = key
    const hostedQuote = file.source.kind === 'hosted' ? file.source.quote : undefined
    if (readOnly || !viewerRef.current || (file.source.kind !== 'item' && !hostedQuote && !message)) return
    return bindFileViewerMenu(viewerRef.current, () => ({
      resource: file.source.kind === 'item' ? { kind: 'file', target: { kind: 'file', itemId: file.source.itemId, version: file.source.version } } : undefined,
      quote: async (selection) => {
        if (hostedQuote) return hostedQuote(selection)
        if (file.source.kind === 'item') return quoteChatFile(file.source.itemId, file.source.version, selection)
        const { UI_EVENTS } = await import('@/lib/uiEvents')
        window.dispatchEvent(new CustomEvent(UI_EVENTS.quoteMessage, { detail: { messageId: message!.id, source: message, senderName: file.fileName, content: selection ? selectedTextQuote(selection) : file.fileName } }))
      },
    }), (error) => toast(error instanceof Error ? error.message : String(error), 'error'))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- source identity retains the menu snapshot across unrelated renders
  }, [key, file.fileName, message?.id, kind, mobile, toast, readOnly])
  /** How far the bytes being read have come (0–1); unknown until the provider carrying them says. */
  const [fraction, setFraction] = useState<number | undefined>(undefined)
  /** The line carrying them is stuck: said in place of "reading" until bytes flow again. */
  const [stalled, setStalled] = useState(false)
  /** The read has taken long enough to say so (READING_SAID_AFTER_MS); bytes already on this machine come before it. */
  const [slow, setSlow] = useState(false)
  // A chat folder's HTML document is given its folder: the files its page names beside it are shown (preview-protocol).
  const [besideOffline, setBesideOffline] = useState<{ machine: string; deviceId: string } | null>(null)
  // The machine a failed read waits for: when the device list sees it go from off to on, the file is read again by itself.
  const [waitingFor, setWaitingFor] = useState<{ deviceId: string; itemId?: string; version?: number } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const readAgain = () => {
    if (refusal && latest.state !== 'unknown') void latest.retry?.()
    else setAttempt(n => n + 1)
  }
  useHolderBack(waitingFor, () => { setWaitingFor(null); setBesideOffline(null); setAttempt((n) => n + 1) })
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
      setRead(null)
      void shownRelease.current?.(); shownRelease.current = undefined
    }
    shownResource.current = resource
    setFraction(undefined)
    setStalled(false)
    setSlow(false)
    const saying = setTimeout(() => { if (live) setSlow(true) }, READING_SAID_AFTER_MS)
    const source = readingFile.source
    if (refusal) { void shownRelease.current?.(); shownRelease.current = undefined; setRead(previewFailure(refusal, t)) }
    // A read that lands after the preview closed is released below; a failure then is not read again.
    if (!refusal && (readingKind !== 'unsupported' || readsUnknown)) void readOnce(async () => {
      try { return await readPreview(readingFile, readingKind, (done, total, stuck) => { if (!live) return; setStalled(stuck === true); if (total > 0) setFraction(done / total) }) }
      catch (error) {
        if (!live) throw error
        const holder = source.kind === 'item' ? await unreadableHolder(source.itemId, source.version) : null
        if (holder) throw new OfflinePreviewRead(holder, error)
        throw error
      }
    }, { networkMode: 'always', retry: (failures, error) => live && failures < 3 && !(error instanceof OfflinePreviewRead) && previewFailure(error, t).retryable === true }).then(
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
        setRead({ ...done, file: readingFile })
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
        // The read already checked the holder afresh. A closed preview must not start another metadata read after sign-out.
        const offline = error instanceof OfflinePreviewRead ? error.holder : null
        setWaitingFor(offline)
        setRead(offline !== null ? { content: null, errorStatus: 'failed', error: holderText(offline) } : previewFailure(previewRefusal(error) ?? error, t))
      },
    )
    return () => { live = false; clearTimeout(saying) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- source and the current record identify the bytes; attempt reads them again
  }, [readKey, resource, contentRevision, refusal, currentId, readingKind, readingFile.document, message?.id, message?.chat_id, t, attempt, refreshAttempt])
  const renewVideo = async (video: HTMLVideoElement) => {
    const current = read
    if (video.dataset.renewing) return
    const fail = (error?: unknown) => setRead(row => row === current ? { ...row, ...previewFailure(error, t) } : row)
    // The lease's expiry is on the backend's clock (`@@@server-clock`).
    if (!current?.renew || serverNow() < (current.expiresAt ?? Infinity)) { fail(); return }
    video.dataset.renewing = 'true'
    const time = video.currentTime, playing = !video.paused
    try {
      const next = await current.renew()
      video.addEventListener('loadedmetadata', () => { video.currentTime = time; if (playing) void video.play().catch(fail) }, { once: true })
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
    void openAttachmentInSystemApp(file.source, savedName).catch((error: unknown) => {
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
    void (file.source.kind === 'hosted' || file.document || sentFileCopy(file.source) ? previewBytes(file).then(({ blob }) => downloadBlob(blob, savedName)) : downloadAttachment(file.source, savedName)).catch((error: unknown) => {
      if (rememberMissing(error)) return
      fileOpenLog.error({ error }, 'preview file download failed'); toast(t('chatArea.downloadFailed'), 'error', messageForUser(error))
    })
  }
  const actions = messageActionItems({ isRetracted: !!message?.retracted_at, content: message?.content ?? null, onForward: !readOnly && message && onForward ? () => onForward(message) : undefined, onDownload: missing ? undefined : download }, t)
  if (file.source.kind === 'hosted' && !missing) for (const app of file.source.openIn ?? []) actions.push({ key: `open-in-${app.key}`, icon: SquareArrowRight, label: app.label, onSelect: app.open })
  const connection = besideOffline ? <ConnectionStatus state="device_offline" subject={besideOffline.machine || t('attachmentView.holderMachine')} testId="message-file-preview-connection" /> : undefined
  // `key`: a read again (the machine back) gives the HTML preview a new registration, so its files are asked for again.
  const shown = read?.binary ? 'unsupported' : read?.text ? 'text' : kind
  const conversationChat = chatId ?? message?.chat_id
  const itemVersion = file.source.kind === 'item' ? file.source.version : undefined
  const hostedSelectable = file.source.kind === 'hosted' ? file.source.selectable : undefined
  const selectable = useMemo((): FileTextSelection | undefined => {
    if (readOnly) return undefined
    if (hostedSelectable) return hostedSelectable
    if (!itemId || !conversationChat) return undefined
    const conversation = { kind: 'chat' as const, chatId: conversationChat }
    return {
      conversation,
      file: { name: file.fileName, target: groupFileLink(itemId, { version: itemVersion }) },
      cite: (cite) => citeIntoConversation(conversation, cite),
      sends: true,
    }
  }, [readOnly, hostedSelectable, itemId, itemVersion, conversationChat, file.fileName])
  return <MessageFilePreviewPanel selectable={selectable} key={attempt} {...(file.source.kind === 'hosted' ? { folders: file.source.folders, annotation: readOnly ? undefined : file.source.annotation, unreadableAction: file.source.unreadableAction, ...(file.source.edit ? { onEdit: file.source.edit } : {}) } : {})} connection={connection} onReadAgain={read?.retryable && !waitingFor && file.source.kind !== 'hosted' ? readAgain : undefined} registerHtml={registerHtml} at={at} viewerRef={viewerRef} fill={fill} tabbed={tabbed} mobile={mobile} file={file} kind={shown} content={read?.content ?? null} videoUrl={read?.videoUrl} onVideoError={renewVideo} loading={(kind !== 'unsupported' || readsUnknown) && read === null} loadingQuiet={!slow && fraction === undefined && !stalled} {...(fraction === undefined ? {} : { loadingFraction: fraction })} {...(stalled ? { loadingLabel: t('chatArea.filePreview.stalled') } : {})} error={read?.error} onBack={onBack} onClose={onClose} actions={actions} onOpenExternal={missing || file.document || (file.source.kind === 'url' && file.source.url.startsWith('blob:')) || (file.source.kind === 'hosted' ? !file.source.openExternal : shown === 'unsupported') ? undefined : openExternal} />
}
