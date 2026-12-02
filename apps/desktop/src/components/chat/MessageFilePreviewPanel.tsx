import { metadataSeparator } from '@/i18n/format'
import { ChevronLeft, ExternalLink, X, MoreHorizontal } from '@/lib/icons'
import { FileMark } from '@gugu/session-ui/file-mark'
import { formatAttachmentSize, type AttachmentMeta } from '@gugu/core/shared/ui/attachmentModels'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { PaneHeader } from '../ui/Pane'
import { useTranslation } from 'react-i18next'
import { openCommentLine } from '@renderer/features/sessions/annotations/selection-line'
import { FILE_VIEWER_MENU_EVENT, type FileViewerMenuRequest } from '@/session/shared/preview/file-viewer-menu'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { htmlSelectionRect } from '../preview/html-preview-selection'
import { fileTextRange } from '../preview/file-text-range'
import { linesPlace } from '../preview/quote-preview-file'
import { FileTextContent, type FileTextSelection } from '../preview/FileTextContent'
import type { HtmlPreviewAnnotationContext } from '../preview/use-html-preview-annotations'
import type { DocumentPreviewKind } from './documentPreview'
import type { MessageActionItem } from './messageActionItems'
import { lazy, Suspense, useContext, useEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'
import { PaneContext, type PaneContextValue } from '@renderer/features/tabs/pane-context'
import { FileToolbar } from '@renderer/features/tabs/file-toolbar'
import { Button as ToolbarButton } from '@renderer/lib/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@renderer/lib/ui/dropdown-menu'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { CsvTable } from '@renderer/lib/editor/csv-renderer'
import { ImageRenderer } from '@renderer/lib/editor/image-renderer'
import { createFileZoomView, FileZoomViewContext, useFileZoom, type FileZoomKind } from '../preview/file-content-zoom'
import { ZoomMenuRow } from '../preview/ZoomMenuRow'
import { usePinchZoom } from '@/hooks/usePinchZoom'
import { pinchZoom, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM } from '@/session/shared/preview/pinch-zoom'
import type { HtmlPreviewRegistration } from '../preview/HtmlPreviewFrame'
import type { FilePlace } from '@gugu/core/shared/ui/guguLink'

// pdf.js, docx-preview and the sheet parser load with the first document opened, not with the chat.
const DocumentPreviewContent = lazy(() => import('./DocumentPreviewContent').then((m) => ({ default: m.DocumentPreviewContent })))

interface MessageFilePreviewPanelProps {
  viewerRef?: Ref<HTMLElement>
  file: Pick<AttachmentMeta, 'fileName' | 'sizeBytes' | 'mimeType'>
  /** 视频:<video> 按需分段取的那个链接(❌ 整段读进内存)。 */
  videoUrl?: string
  onVideoError?: (video: HTMLVideoElement) => void
  kind: DocumentPreviewKind
  content: string | ArrayBuffer | null
  loading: boolean
  /** Pending, but not long enough to say so: a read answered from this machine shows nothing before its content. */
  loadingQuiet?: boolean
  error?: string
  /** Fallback after the reader's automatic recovery is exhausted. */
  onReadAgain?: () => void
  /** 读的时候那一行字(手机附件卡:「正在从那台电脑取 2.0 MB / 6.0 MB」)。不给 = 通用的「加载中」。 */
  loadingLabel?: string
  /** 读到几成(0–1),给了就在那行字下面画一条进度。 */
  loadingFraction?: number
  actions?: MessageActionItem[]
  /** 交给系统打开。不给 = 这份文件没有可交出去的地址(手机从那台电脑现读的附件卡,#7193),不摆这一枚。 */
  onOpenExternal?: () => void
  /** 回到打开文件的 App/列表;关闭整栏仍由 onClose 处理。 */
  onBack?: () => void
  onClose: () => void
  mobile?: boolean
  /** Fills the box it is put in (beside an App, AppPeek) instead of taking a side panel's width. */
  fill?: boolean
  /** The host tab already carries this file name and its close button. */
  tabbed?: boolean
  /** An HTML document's preview with the files beside it (a chat folder's document). */
  registerHtml?: (documentHtml: string) => Promise<HtmlPreviewRegistration>
  /** The place a link named: a PDF's `page`, an HTML page's anchor. */
  at?: FilePlace
  /** The folders above this file, outermost first; one with `open` goes to its list. */
  folders?: readonly { name: string; open?: () => void }[]
  /** This file's source can be edited: the toolbar offers Edit. */
  onEdit?: () => void
  /** The next step under a file it cannot draw, or could not read. */
  unreadableAction?: ReactNode
  /**
   * The state of the machine the page's files are kept on, in the header (owner 11-08: connection state lives in the
   * header, ❌ a bar above the document). A `ConnectionStatus`.
   */
  connection?: ReactNode
  /** Its text's selection menu (FileSelectionMenu): whose conversation, the file as its readers name it, where a cite goes. */
  selectable?: FileTextSelection
  /** A session's HTML page takes comments on the page itself (use-html-preview-annotations). */
  annotation?: Omit<HtmlPreviewAnnotationContext, 'toolbar'>
}

/** The reading zoom each kind of preview keeps (a video or an unsupported file has none). */
const READING_ZOOM: Partial<Record<DocumentPreviewKind, FileZoomKind>> = { image: 'image', markdown: 'markdown', text: 'text-code', html: 'html', pdf: 'pdf', docx: 'docx' }

export function MessageFilePreviewPanel(props: MessageFilePreviewPanelProps) {
  const { viewerRef, file, kind, content, error, mobile = false, fill = false, selectable, annotation } = props
  const { t } = useTranslation('messaging')
  const { translate } = useSessionMessages()
  const pane = useContext(PaneContext)?.pane
  const tabId = pane?.resolvedActiveTabId
  // This panel's own zoom: its ⋯ menu row and the document under it change it; a panel beside it keeps its own (#2567).
  const [zoomView] = useState(createFileZoomView)
  const [annotationToolbar, setAnnotationToolbar] = useState<HTMLSpanElement | null>(null)
  const htmlAnnotation = kind === 'html' && !mobile && annotation ? annotation : undefined
  const annotationAction = htmlAnnotation ? <span ref={setAnnotationToolbar} className="inline-flex" /> : null
  const fileToolbar = filePreviewToolbar(props, { pane, tabId, zoomView, annotationAction, t, translate })
  const [undrawable, setUndrawable] = useState<string | null>(null)
  const failure = error ?? (undrawable !== null && undrawable === content ? t('chatArea.filePreview.renderFailed') : undefined)
  const textRef = useRef<HTMLDivElement>(null)
  const selectionRoot = useRef<HTMLDivElement>(null)
  useFilePreviewCommentSelection(selectionRoot, selectable, kind, content)
  const { zoom, setZoom } = useFileZoom(kind === 'markdown' ? 'markdown' : 'text-code', textRef, undefined, zoomView)
  usePinchZoom(textRef, delta => setZoom(value => pinchZoom(value, delta, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM)))
  const meta = previewFileMetadata(file)
  return (
    <FileZoomViewContext.Provider value={zoomView}>
    <aside ref={viewerRef} data-testid="message-file-preview-panel" data-preview-kind={kind} style={{ width: mobile || fill ? '100%' : 'clamp(380px, 38vw, 520px)', height: '100%', flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderLeft: mobile || fill ? undefined : '1px solid var(--border-subtle)', background: 'var(--bg-primary)' }}>
      {/* 手机左上返回、右上消息动作;桌面从 App/列表打开时左上返回。页签里:页签就是文件名、×(关掉回上一页)和最大化,不再画一行。 */}
      {previewHeader(props, t, meta, annotationAction)}
      {previewActions(props, fileToolbar, t)}
      {/* 大小还不知道(手机附件卡正从那台电脑读,或没读到)就不写,❌ 写一个「0 B」。手机上这一行进了页头。 */}
      {previewSize(props, fileToolbar)}
      <div ref={element => { selectionRoot.current = element; textRef.current = kind === 'text' || kind === 'markdown' ? element : null }} data-file-selection style={{ flex: 1, minHeight: 0, overflow: 'auto', color: 'var(--text-primary)' }}>
        {filePreviewBody(props, failure, fileToolbar, zoom, setUndrawable, t)}
        {fileDocumentPreview(props, failure, htmlAnnotation, annotationToolbar)}
      </div>
    </aside>
    </FileZoomViewContext.Provider>
  )
}

type PreviewTranslation = ReturnType<typeof useTranslation<'messaging'>>['t']

function filePreviewToolbar(props: MessageFilePreviewPanelProps, { pane, tabId, zoomView, annotationAction, t, translate }: {
  pane: PaneContextValue['pane'] | undefined
  tabId: string | undefined
  zoomView: ReturnType<typeof createFileZoomView>
  annotationAction: ReactNode
  t: PreviewTranslation
  translate: ReturnType<typeof useSessionMessages>['translate']
}) {
  const { folders, file, connection, onEdit, kind, actions = [], onOpenExternal, tabbed = false, mobile = false } = props
  return tabbed && !mobile && pane && tabId
    ? <FileToolbar host={pane} tabId={tabId} path={<span className="flex min-w-0 flex-1 items-center justify-end overflow-hidden whitespace-nowrap">
      <span className="flex min-w-0 flex-[0_2_auto] items-center justify-end overflow-hidden text-xs text-[var(--text-secondary)]">
        {folders?.map(({ name, open }, index) => <span key={index} className="flex shrink-0 items-center">{open ? <ToolbarButton size="xs" variant="ghost" className="h-auto px-0 font-normal" onClick={open}>{name}</ToolbarButton> : name}<span className="px-1">/</span></span>)}
      </span>
      <span className="min-w-0 flex-1 truncate" title={file.fileName}>{file.fileName}</span>
      {connection ? <span className="ml-2 flex min-w-0 shrink text-xs text-[var(--text-secondary)]">{connection}</span> : null}
    </span>} actions={annotationAction} mode={onEdit || kind === 'text' || kind === 'markdown' ? 'preview' : undefined} canEdit={!!onEdit} onModeChange={(next) => { if (next === 'source') onEdit?.() }} menu={<DropdownMenu>
      <DropdownMenuTrigger render={<ToolbarButton size="icon-sm" variant="ghost" aria-label={translate('tabs.more')} title={translate('tabs.more')} />}><MoreHorizontal className="size-3.5" /></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((item) => <DropdownMenuItem key={item.key} disabled={item.disabled} onClick={item.onSelect}><item.icon />{item.label}</DropdownMenuItem>)}
        {onOpenExternal && <DropdownMenuItem onClick={onOpenExternal}><ExternalLink />{t('chatArea.filePreview.openExternal')}</DropdownMenuItem>}
        {READING_ZOOM[kind] ? <><DropdownMenuSeparator /><ZoomMenuRow kind={READING_ZOOM[kind]} view={zoomView} /></> : null}
      </DropdownMenuContent>
    </DropdownMenu>} /> : null
}

function mobilePreviewHeader(props: MessageFilePreviewPanelProps, t: PreviewTranslation, meta: string) {
  const { file, connection, onBack, onClose, actions = [] } = props
  return (
    <PaneHeader
      mobile
      divider
      title={
        <span className="gg-pane-title-stack">
          <h2 className="gg-pane-title">{file.fileName}</h2>
          {meta || connection ? <span data-testid="message-file-preview-meta" className="gg-pane-meta">{meta ? <span>{meta}</span> : null}{meta && connection ? ' ' : null}{connection}</span> : null}
        </span>
      }
      leading={<IconButton size="lg" aria-label={t(onBack ? 'common.back' : 'common.close')} onClick={onBack ?? onClose}>{onBack ? <ChevronLeft /> : <X />}</IconButton>}
      actions={actions.map((item) => <IconButton key={item.key} size="lg" aria-label={item.label} title={item.label} disabled={item.disabled} onClick={item.onSelect}><item.icon /></IconButton>)}
    />
  )
}

function desktopPreviewHeader(props: MessageFilePreviewPanelProps, t: PreviewTranslation, annotationAction: ReactNode) {
  const { file, connection, onBack, onClose } = props
  return (
    <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '16px 18px 12px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
        {onBack ? <IconButton size="md" aria-label={t('common.back')} onClick={onBack}><ChevronLeft size={18} /></IconButton> : <FileMark name={file.fileName} mime={file.mimeType} size={18} />}
        <span className="flex min-w-0 flex-col">
          <strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)', fontSize: 'var(--font-title)' }}>{file.fileName}</strong>
          {connection ? <span className="flex min-w-0 text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-secondary)]">{connection}</span> : null}
        </span>
      </div>
      {annotationAction}
      <IconButton size="md" aria-label={onBack ? t('common.close') : t('chatArea.filePreview.close')} title={onBack ? t('common.close') : t('chatArea.filePreview.close')} onClick={onClose}><X size={18} /></IconButton>
    </header>
  )
}

function previewHeader(props: MessageFilePreviewPanelProps, t: PreviewTranslation, meta: string, annotationAction: ReactNode) {
  if (props.tabbed && !props.mobile) return null
  return props.mobile ? mobilePreviewHeader(props, t, meta) : desktopPreviewHeader(props, t, annotationAction)
}

function previewFileMetadata(file: MessageFilePreviewPanelProps['file']) {
  // 手机页头第二行:扩展名 + 大小(「HTML · 791 B」);大小还不知道就只写扩展名。❌ MIME 原文。
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(file.fileName)?.[1]?.toUpperCase() ?? null
  return [extension, file.sizeBytes > 0 ? formatAttachmentSize(file.sizeBytes) : null].filter(Boolean).join(metadataSeparator())
}

function previewActions(props: MessageFilePreviewPanelProps, fileToolbar: ReactNode, t: PreviewTranslation) {
  const { mobile, actions = [], onOpenExternal, tabbed, connection } = props
  return fileToolbar ?? (mobile ? null : <div style={{ display: 'flex', gap: 8, padding: '10px 18px', flexShrink: 0 }}>
    {actions.map((item) => <Button key={item.key} variant="secondary" size="sm" aria-label={item.label} title={item.label} disabled={item.disabled} onClick={item.onSelect}><item.icon size={15} />{item.label}</Button>)}
    {onOpenExternal ? <Button variant="secondary" size="sm" aria-label={t('chatArea.filePreview.openExternal')} title={t('chatArea.filePreview.openExternal')} onClick={onOpenExternal}><ExternalLink size={15} />{t('chatArea.filePreview.openExternal')}</Button> : null}
    {tabbed && connection ? <span className="flex min-w-0 items-center text-[length:var(--font-caption)] text-[var(--text-secondary)]">{connection}</span> : null}
  </div>)
}

function previewSize(props: MessageFilePreviewPanelProps, fileToolbar: ReactNode) {
  const { mobile, loading, error, file } = props
  return fileToolbar || mobile || ((loading || error) && file.sizeBytes === 0) ? null : <div style={{ padding: '0 18px 10px', color: 'var(--text-tertiary)', fontSize: 'var(--font-caption)', flexShrink: 0 }}>{formatAttachmentSize(file.sizeBytes)}{file.mimeType ? ` (${file.mimeType})` : ''}</div>
}

function pendingPreview(props: MessageFilePreviewPanelProps, t: PreviewTranslation) {
  const { loadingQuiet, loadingLabel, loadingFraction } = props
  if (loadingQuiet) return <div style={statusStyle} data-testid="message-file-preview-loading" data-quiet="" />
  return <div style={statusStyle} data-testid="message-file-preview-loading">{loadingLabel ?? t('chatArea.filePreview.loading')}{loadingFraction !== undefined ? <progress className="gg-progress" value={loadingFraction} max={1} /> : null}</div>
}

function previewReadFailure(props: MessageFilePreviewPanelProps, failure: string, t: PreviewTranslation) {
  const { onReadAgain, unreadableAction } = props
  return <div style={{ ...statusStyle, color: 'var(--danger-fg)' }}><p role="alert">{failure}</p>{onReadAgain ? <Button size="sm" variant="secondary" onClick={onReadAgain}>{t('chatArea.filePreview.readAgain')}</Button> : unreadableAction ? <div>{unreadableAction}</div> : null}</div>
}

function loadedFilePreview(props: MessageFilePreviewPanelProps, fileToolbar: ReactNode, zoom: number, setUndrawable: (content: string) => void, t: PreviewTranslation) {
  const { kind, content, file, videoUrl, onVideoError, unreadableAction, selectable } = props
  if (kind === 'video') return <video data-testid="message-file-preview-video" src={videoUrl} onError={event => onVideoError?.(event.currentTarget)} controls autoPlay playsInline className="block max-h-full w-full" />
  if (kind === 'unsupported') return <div style={statusStyle}>{t('chatArea.filePreview.unsupported')}{unreadableAction ? <div>{unreadableAction}</div> : null}</div>
  if (kind === 'image' && typeof content === 'string') return <ImageRenderer file={{ path: file.fileName, content }} onError={() => setUndrawable(content)} />
  if (typeof content === 'string' && kind === 'text' && /\.csv$/i.test(file.fileName)) return <CsvTable content={content} />
  if (typeof content === 'string' && (kind === 'text' || kind === 'markdown')) return <FileTextContent key={content} content={content} kind={kind} selectable={selectable} style={{ padding: fileToolbar ? '4px 18px 16px' : '16px 18px', zoom }} />
  return null
}

function filePreviewBody(props: MessageFilePreviewPanelProps, failure: string | undefined, fileToolbar: ReactNode, zoom: number, setUndrawable: (content: string) => void, t: PreviewTranslation) {
  if (props.loading) return pendingPreview(props, t)
  if (failure) return previewReadFailure(props, failure, t)
  return loadedFilePreview(props, fileToolbar, zoom, setUndrawable, t)
}

function fileDocumentPreview(props: MessageFilePreviewPanelProps, failure: string | undefined, htmlAnnotation: MessageFilePreviewPanelProps['annotation'], annotationToolbar: HTMLSpanElement | null) {
  const { kind, loading, content, file, onOpenExternal, registerHtml, at } = props
  const isDocument = kind === 'html' || kind === 'pdf' || kind === 'docx' || kind === 'pptx' || kind === 'xlsx'
  return isDocument && !failure && (
    <Suspense fallback={loading ? null : <div style={statusStyle} data-testid="message-file-preview-loading" data-quiet="" />}>
      <DocumentPreviewContent kind={kind} content={loading ? null : content} title={file.fileName} onOpenExternally={onOpenExternal} registerHtml={registerHtml} at={at} htmlAnnotation={htmlAnnotation && { ...htmlAnnotation, toolbar: annotationToolbar }} />
    </Suspense>
  )
}

const statusStyle: React.CSSProperties = { padding: '20px 18px', color: 'var(--text-secondary)', fontSize: 'var(--font-body)', lineHeight: 1.6 }

function useFilePreviewCommentSelection(selectionRoot: RefObject<HTMLDivElement | null>, selectable: FileTextSelection | undefined, kind: DocumentPreviewKind, content: string | ArrayBuffer | null) {
  const commentContainer = useUiPortalContainer()
  const { conversation, file: commentFile, sends } = selectable ?? {}
  useEffect(() => {
    const body = selectionRoot.current
    const viewer = body?.closest('aside')
    if (!body || !viewer || !conversation || !commentFile || !sends) return
    let pending: { id: string; open: () => void } | undefined
    const receive = (event: Event) => {
      const request = (event as CustomEvent<FileViewerMenuRequest>).detail
      if (request.action === 'comment-selection') {
        if (pending?.id === request.requestId) pending.open()
        pending = undefined
        return
      }
      if (request.action !== 'snapshot') return
      pending = undefined
      const open = (at: Range | DOMRect, text: string, places: ReturnType<typeof linesPlace>[]) => {
        request.commentable = true
        pending = { id: request.requestId, open: () => {
          openCommentLine(conversation, at, body, { kind: 'file', file: commentFile, text, places }, commentContainer ?? null)
          if ('startContainer' in at) body.ownerDocument.getSelection()?.removeAllRanges()
        } }
      }
      prepareCommentAtSelection(body, kind, content, request, open)
    }
    viewer.addEventListener(FILE_VIEWER_MENU_EVENT, receive)
    return () => viewer.removeEventListener(FILE_VIEWER_MENU_EVENT, receive)
  }, [commentContainer, commentFile, content, conversation, kind, selectionRoot, sends])
}

function prepareCommentAtSelection(
  body: HTMLDivElement,
  kind: DocumentPreviewKind,
  content: string | ArrayBuffer | null,
  request: FileViewerMenuRequest,
  open: (at: Range | DOMRect, text: string, places: ReturnType<typeof linesPlace>[]) => void,
) {
  if (kind === 'html' && request.htmlSelectionPoint && request.selection.text.trim()) {
    const { text } = request.selection
    open(htmlCommentAnchor(body, request.htmlSelectionPoint, text), text, [])
  } else if ((kind === 'markdown' || kind === 'text') && typeof content === 'string') {
    const pick = textCommentAnchor(body, content, kind)
    if (pick) open(pick.range, pick.text, [linesPlace(pick.startLine, pick.endLine)])
  }
}

function htmlCommentAnchor(body: HTMLDivElement, point: NonNullable<FileViewerMenuRequest['htmlSelectionPoint']>, text: string) {
  const { x, y } = point
  const frame = body.ownerDocument.elementFromPoint(x, y)
  const rect = frame instanceof HTMLIFrameElement && body.contains(frame) ? htmlSelectionRect(frame, text) : null
  return rect ?? new DOMRect(x, y, 0, 0)
}

function textCommentAnchor(body: HTMLDivElement, content: string, kind: 'text' | 'markdown') {
  const selected = body.ownerDocument.getSelection()
  const range = selected?.rangeCount ? selected.getRangeAt(0) : null
  const text = body.querySelector<HTMLElement>('[data-file-cite]')
  const pick = text && range && fileTextRange(text, range, content, kind)
  return pick?.text.trim() && range ? { ...pick, range: range.cloneRange() } : null
}
