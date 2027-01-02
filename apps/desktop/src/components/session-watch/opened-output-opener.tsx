import { platform } from '@/platform'
import { notifyCopied } from '@/lib/copyFeedback'
import { messageForUser } from '@/lib/userFacingError';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { OPENED_FILE_MAX_BYTES } from '@gugu/session-core/session-record/contract'
import type { AttachmentMeta } from '@gugu/core/shared/ui/attachmentModels'
import { formatBytes } from '@renderer/utils/formatBytes'
import { bindFileViewerMenu } from '@/components/preview/file-viewer-menu'
import { workspaceFileQuote } from '@/components/preview/quote-preview-file'
import { selectionConversationOf } from '@/session/shared/extensions/file-selection'
import { MessageFilePreviewPanel } from '@/components/chat/MessageFilePreviewPanel'
import type { DocumentPreviewKind } from '@/components/chat/documentPreview'
import type { ChatCommands, OpenedOutput } from '@gugu/session-chat-ui'
import { useToast } from '@/components/toastContext'
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/Menu'
import { useExternalMenuTrigger } from '@/components/ui/externalMenuTrigger'
import { Sheet } from '@/components/ui/Sheet'
import { keepFile } from '@/lib/files/keepFile'
import { saveWithFeedback } from '@/lib/files/saveFeedback'
import { Button } from '@/components/ui/Button'
import { messageActionItems } from '@/components/chat/messageActionItems'
import { openImageViewer } from '@/lib/imageViewer'
import { rendererLogger } from '@/lib/log'
import type { OpenedOutputHandlers } from './opened-output-handlers'
import { OpenedFileChangedError, OpenedFileTooLargeError, openedFileSource, phoneOpenPlan, readWholeOpenedFile } from './opened-output-open'
import { readOpenedFileChunk, SessionpageRpcError } from './sessionpage-rpc'

const log = rendererLogger('mobile/opened-output')
type FileOpenSource = Parameters<NonNullable<ChatCommands['onOpenFile']>>[0]['source']
const workingCopySources = new Set<FileOpenSource | undefined>(['diff', 'resource-link', 'prose-link'])

type Preview = {
  path: string
  source?: FileOpenSource
  file: AttachmentMeta
  kind: DocumentPreviewKind
  /** 读到的字节;下载就交它。没读进来(太大预览不了)= null。 */
  blob: Blob | null
  content: string | ArrayBuffer | null
  loading: boolean
  /** 读到哪了(从那台电脑分块取,大文件要等一会儿)。还没读到第一块 = 没有。 */
  progress?: { read: number; size: number }
  error?: string
  /** Too large to preview: what is left is to download it. */
  downloadOnly?: boolean
}

/**
 * 手机会话页里点附件卡(#7193):网页交给浏览器;文件从那台电脑现读 —— 读的时候就是一整页预览在转,
 * 读到了图进看图器、文档在这页里画(App 现成的那张预览,与聊天里的附件同一份)。
 * 读不到就在这页里说为什么(那台机器给的原因),❌ 点了没反应。
 */
export function useOpenedOutputOpener({ deviceId, sessionId, onQuote, readFileChunk, readWorkingCopy }: {
  deviceId: string; sessionId: string; onQuote: (text: string) => void
  readFileChunk?: (input: import('@gugu/session-core/session-record/contract').SessionpageOpenedFileReadRequest) => Promise<import('@gugu/session-core/session-record/contract').SessionpageOpenedFileChunk>
  /** A file the timeline names (a link, an edited file): its working copy's, not the opened-output ledger's. */
  readWorkingCopy?: (input: import('@gugu/session-core/session-record/contract').SessionpageOpenedFileReadRequest) => Promise<import('@gugu/session-core/session-record/contract').SessionpageOpenedFileChunk>
}): {
  handlers: OpenedOutputHandlers
  openFile: (path: string, source?: FileOpenSource) => void
  panel: ReactNode
} {
  const { t } = useTranslation('main')
  const { t: messageT } = useTranslation('messaging')
  const { toast } = useToast()
  const [preview, setPreview] = useState<Preview | null>(null)
  // 卡上「预览 ▾ / 浏览器 ▾」点开的那张打开方式菜单:锚在那枚按钮下面(❌ 底部抽屉)。
  // 「▾」在 Solid 画的行里:按同一条 Trigger 规则(再点一次就关,按它不算点外面)。
  const menuTrigger = useExternalMenuTrigger<OpenedOutput>()
  const { opened: menu, press } = menuTrigger
  const requestRef = useRef<AbortController | null>(null)
  const blobUrlRef = useRef<{ url: string; image?: { name: string; path: string } } | null>(null)

  const releaseBlobUrl = useCallback(() => {
    if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current.url)
    blobUrlRef.current = null
  }, [])

  const close = useCallback(() => {
    requestRef.current?.abort()
    requestRef.current = null
    setPreview(null)
  }, [])

  useEffect(() => () => { requestRef.current?.abort(); releaseBlobUrl() }, [releaseBlobUrl])

  const path = preview?.path
  const viewerRef = useCallback((element: HTMLElement | null) => {
    if (!element || !path) return
    return bindFileViewerMenu(element, () => ({
      quote: selection => { onQuote(workspaceFileQuote(path, selection)); close() },
    }), error => toast(String(error), 'error'))
  }, [path, onQuote, close, toast])

  const describeFailure = useCallback(
    (error: unknown, source?: FileOpenSource): string => {
      if (error instanceof OpenedFileChangedError) return t('agentWatch.output.fileChanged')
      if (error instanceof SessionpageRpcError) {
        if (error.code === 'not_opened') return t(source === 'diff' ? 'agentWatch.output.editedNotOpened' : 'agentWatch.output.notOpened')
        if (error.code === 'file_missing') return t('agentWatch.output.fileMissing')
      }
      return t('agentWatch.output.readFailed')
    },
    [t],
  )

  const fileRead = useCallback((path: string, source?: FileOpenSource) => ({
    read: (chunk: Parameters<typeof readOpenedFileChunk>[1]) => readFileChunk ? readFileChunk(chunk)
      : readWorkingCopy && workingCopySources.has(source) ? readWorkingCopy(chunk)
        : readOpenedFileChunk(deviceId, chunk),
    conversationId: sessionId,
    path,
    retryTransient: true,
  }), [deviceId, sessionId, readFileChunk, readWorkingCopy])

  /**
   * 「下载」: written to the phone as it is read, so any size; said by the save's own notice, which outlives this page
   * (@@@save-feedback). `held`: the bytes the preview already read.
   */
  const download = useCallback((file: { path: string; name: string; mimeType: string; source?: FileOpenSource }, held?: Blob) => {
    void keepFile([], (leave) => saveWithFeedback(`opened:${sessionId}:${file.path}`, file.name, leave, async ({ signal, progress, save }) => save(
      held ?? await openedFileSource({ ...fileRead(file.path, file.source), signal, contentType: file.mimeType, onProgress: progress }),
      file.name,
    ))).catch((error: unknown) => {
      log.error({ error, path: file.path }, 'opened file save failed')
      // Only a Gugu that still caps these reads says too_large: its computer needs the update.
      const reason = error instanceof SessionpageRpcError && error.code === 'too_large' ? t('agentWatch.output.computerOutdated')
        : error instanceof OpenedFileChangedError || error instanceof SessionpageRpcError ? describeFailure(error, file.source)
          : messageForUser(error)
      toast(t('agentWatch.output.saveFailed'), 'error', reason)
    })
  }, [sessionId, fileRead, describeFailure, t, toast])

  /** 点整行(默认方式):打开。 */
  const openOutput = useCallback(
      (output: OpenedOutput, opts: { source?: FileOpenSource } = {}) => {
        const plan = phoneOpenPlan(output)
        if (plan.kind === 'machine-only') return
        if (plan.kind === 'browser') {
          window.open(plan.url, '_blank', 'noopener,noreferrer')
          return
        }
        requestRef.current?.abort()
        releaseBlobUrl()
        const request = new AbortController()
        requestRef.current = request
        const kind: DocumentPreviewKind = plan.view === 'image' ? 'unsupported' : plan.view
        const file: AttachmentMeta = { kind: 'file', fileName: plan.name, mimeType: plan.mimeType, url: '', sizeBytes: 0 }
        setPreview({ path: plan.path, source: opts.source, file, kind, blob: null, content: null, loading: true })
        void readWholeOpenedFile({
          ...fileRead(plan.path, opts.source),
          signal: request.signal,
          onProgress: (read, size) => {
            if (requestRef.current !== request) return
            setPreview((current) => (current && current.loading ? { ...current, progress: { read, size } } : current))
          },
        })
          .then(async (bytes) => {
            if (requestRef.current !== request) return
            const blob = new Blob([bytes], plan.mimeType ? { type: plan.mimeType } : {})
            requestRef.current = null
            const url = URL.createObjectURL(blob)
            blobUrlRef.current = { url, ...(plan.view === 'image' ? { image: { name: plan.name, path: plan.path } } : {}) }
            if (plan.view === 'image') {
              // 图走全 app 唯一的看图器;这一页只是读的时候的等待,读到就让位。
              setPreview(null)
              return
            }
            const content =
              kind === 'text' || kind === 'markdown' || kind === 'html'
                ? new TextDecoder().decode(bytes)
                : kind === 'audio' ? url
                : kind === 'video' || kind === 'unsupported' ? null : await blob.arrayBuffer()
            setPreview({ path: plan.path, source: opts.source, file: { ...file, url, sizeBytes: bytes.length }, kind, blob, content, loading: false })
          })
          .catch((error: unknown) => {
            if (request.signal.aborted || requestRef.current !== request) return
            requestRef.current = null
            log.warn({ error, path: plan.path }, 'opened file read failed')
            const tooLarge = error instanceof OpenedFileTooLargeError || error instanceof SessionpageRpcError && error.code === 'too_large'
            setPreview({ path: plan.path, source: opts.source, file: { ...file, sizeBytes: error instanceof OpenedFileTooLargeError ? error.size : 0 }, kind, blob: null, content: null, loading: false,
              error: tooLarge ? t('agentWatch.output.tooLarge', { limit: formatBytes(OPENED_FILE_MAX_BYTES) }) : describeFailure(error, opts.source),
              ...(tooLarge ? { downloadOnly: true } : {}) })
          })
      },
    [fileRead, releaseBlobUrl, describeFailure, t],
  )

  const copy = useCallback(
    (text: string) => {
      void platform.writeClipboardText(text).then(
        () => notifyCopied(t('agentWatch.output.copied')),
        (error: unknown) => {
          log.error({ error }, 'opened-output copy failed')
          toast(t('agentWatch.output.copyFailed'), 'error', messageForUser(error))
        },
      )
    },
    [t, toast],
  )

  const handlers = useMemo<OpenedOutputHandlers>(
    () => ({
      outputUnavailable: (output) => (phoneOpenPlan(output).kind === 'machine-only' ? t('agentWatch.output.machineOnly') : null),
      onOpenOutput: ({ output }) => openOutput(output),
      // 点整行在手机上是什么:文件 = 整页预览,网页 = 交给浏览器。写在下拉钮上。
      outputOpenMode: (output) => {
        const kind = phoneOpenPlan(output).kind
        return kind === 'file' ? { label: t('agentWatch.output.modePreview'), menu: true } : kind === 'browser' ? { label: t('agentWatch.output.modeBrowser'), menu: true } : null
      },
      onOutputMenu: ({ output, anchor }) => press(anchor, output),
    }),
    [t, openOutput, press],
  )

  const menuPlan = menu && phoneOpenPlan(menu.value)
  const menuNode =
    menu && menuPlan && menuPlan.kind !== 'machine-only' ? (
      <Menu anchor={menu.anchor} onClose={(details) => menuTrigger.onOpenChange(false, details)}>
        <MenuItem shortcut={t('agentWatch.output.default')} onClick={() => openOutput(menu.value)}>
          {t(menuPlan.kind === 'file' ? 'agentWatch.output.preview' : 'agentWatch.output.browser')}
        </MenuItem>
        <MenuSeparator />
        {menuPlan.kind === 'file'
          ? <><MenuItem onClick={() => download(menuPlan)}>{t('agentWatch.output.download')}</MenuItem>
            <MenuItem onClick={() => copy(menuPlan.path)}>{t('agentWatch.output.copyPath')}</MenuItem></>
          : <MenuItem onClick={() => copy(menuPlan.url)}>{t('agentWatch.output.copyLink')}</MenuItem>}
      </Menu>
    ) : null

  const closed = () => {
    const blob = blobUrlRef.current
    const image = blob?.image
    if (blob && image) openImageViewer([{ url: blob.url, alt: image.name, file: { name: image.name }, quote: () => onQuote(workspaceFileQuote(image.path, null)) }])
    else releaseBlobUrl()
  }
  const shown = preview && { path: preview.path, name: preview.file.fileName, mimeType: preview.file.mimeType, source: preview.source }
  const downloadPreview = shown ? () => download(shown, preview.blob ?? undefined) : undefined

  const sheet = (
    <Sheet open={preview !== null} onClosed={closed} fullScreenMobile onClose={close} ariaLabel={preview?.file.fileName} testId="opened-output-preview-sheet">
      {preview ? <MessageFilePreviewPanel
        viewerRef={viewerRef}
        mobile
        file={preview.file}
        videoUrl={preview.file.url || undefined}
        kind={preview.kind}
        content={preview.content}
        // A phone's task page cites into this session's composer; it has no Send of its own: Copy · Cite.
        selectable={{ conversation: selectionConversationOf({ session: sessionId }), file: { name: preview.file.fileName, target: preview.path },
          cite: (cite) => { onQuote(cite.draft); close() }, sends: false }}
        loading={preview.loading}
        loadingLabel={
          preview.progress
            ? t('agentWatch.output.reading', { read: formatBytes(preview.progress.read), total: formatBytes(preview.progress.size) })
            : t('agentWatch.output.readingStart')
        }
        {...(preview.progress && preview.progress.size > 0 ? { loadingFraction: preview.progress.read / preview.progress.size } : {})}
        {...(preview.error ? { error: preview.error } : {})}
        onClose={close}
        {...(preview.downloadOnly && downloadPreview ? { unreadableAction: <Button size="sm" onClick={downloadPreview}>{t('agentWatch.output.download')}</Button> } : {})}
        actions={messageActionItems({ isRetracted: false, content: null, onDownload: preview.blob || preview.downloadOnly ? downloadPreview : undefined }, messageT)}
      /> : null}
    </Sheet>
  )

  const openFile = useCallback((path: string, source?: FileOpenSource) => openOutput({ kind: 'file', path }, { source }), [openOutput])
  return {
    handlers,
    openFile,
    panel: (
      <>
        {sheet}
        {menuNode}
      </>
    ),
  }
}
