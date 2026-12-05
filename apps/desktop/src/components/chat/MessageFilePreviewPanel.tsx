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
import { PaneContext } from '@renderer/features/tabs/pane-context'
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
import { isDom } from '@shared/dom-realm'
import { PageLoading } from '../../lib/loading/PageLoading'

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
  /** When the wait for it began (its tab's waiting page): a picture's spinner counts its 200 ms from there (PageLoading). */
  loadingSince?: number
  loadingQuiet?: boolean
  error?: string
  onReadAgain?: () => void
  loadingLabel?: string
  loadingFraction?: number
  actions?: MessageActionItem[]
  // #7193 A machine-streamed mobile attachment may have no external URL. Hide system-open in that case.
  onOpenExternal?: () => void
  onBack?: () => void
  onClose: () => void
  mobile?: boolean
  fill?: boolean
  tabbed?: boolean
  registerHtml?: (documentHtml: string) => Promise<HtmlPreviewRegistration>
  at?: FilePlace
  folders?: readonly { name: string; open?: () => void }[]
  onEdit?: () => void
  unreadableAction?: ReactNode
  // Owner 11-08 put this connection state in the header to keep the document free of an extra bar.
  connection?: ReactNode
  selectable?: FileTextSelection
  annotation?: Omit<HtmlPreviewAnnotationContext, 'toolbar'>
}
const READING_ZOOM: Partial<Record<DocumentPreviewKind, FileZoomKind>> = { image: 'image', markdown: 'markdown', text: 'text-code', html: 'html', pdf: 'pdf', docx: 'docx' }

export function MessageFilePreviewPanel(props: MessageFilePreviewPanelProps) {
  const { viewerRef, file, kind, content, error, mobile = false, fill = false, selectable, annotation, folders, connection,
    onEdit, actions = [], onOpenExternal, tabbed = false, onBack, onClose, loading, loadingSince, loadingQuiet, loadingLabel, loadingFraction,
    onReadAgain, unreadableAction, videoUrl, onVideoError, registerHtml, at } = props
  const { t } = useTranslation('messaging')
  const { translate } = useSessionMessages()
  const pane = useContext(PaneContext)?.pane, tabId = pane?.resolvedActiveTabId
  // #2567 The toolbar and viewer share this panel’s zoom. A neighboring preview must keep its own.
  const [zoomView] = useState(createFileZoomView)
  const [annotationToolbar, setAnnotationToolbar] = useState<HTMLSpanElement | null>(null)
  const htmlAnnotation = kind === 'html' && !mobile ? annotation : undefined
  const annotationAction = htmlAnnotation ? <span ref={setAnnotationToolbar} className="inline-flex" /> : null
  const [undrawable, setUndrawable] = useState<string | null>(null)
  const [openedAt] = useState(Date.now)
  const [drawn, setDrawn] = useState<string | null>(null)
  const failure = error ?? (undrawable !== null && undrawable === content ? t('chatArea.filePreview.renderFailed') : undefined)
  const fullWidth = mobile || fill
  const textRef = useRef<HTMLDivElement>(null), selectionRoot = useRef<HTMLDivElement>(null)
  useFilePreviewCommentSelection(selectionRoot, selectable, kind, content)
  const { zoom, setZoom } = useFileZoom(kind === 'markdown' ? 'markdown' : 'text-code', textRef, undefined, zoomView)
  usePinchZoom(textRef, delta => setZoom(value => pinchZoom(value, delta, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM)))
  const fileToolbar = (() => tabbed && !mobile && pane && tabId
      ? <FileToolbar host={pane} tabId={tabId} path={<span className="flex min-w-0 flex-1 items-center justify-end overflow-hidden whitespace-nowrap">
        <span className="flex min-w-0 flex-[0_2_auto] items-center justify-end overflow-hidden text-xs text-[var(--text-secondary)]">
          {folders?.map(({ name, open }, index) => <span key={index} className="flex shrink-0 items-center">{open ? <ToolbarButton size="xs" variant="ghost" className="h-auto px-0 font-normal" onClick={open}>{name}</ToolbarButton> : name}<span className="px-1">/</span></span>)}
        </span>
        <span className="min-w-0 flex-1 truncate" title={file.fileName}>{file.fileName}</span>
        {connection ? <span className="ml-2 flex min-w-0 shrink text-xs text-[var(--text-secondary)]">{connection}</span> : null}
      </span>} actions={annotationAction} mode={onEdit || isTextKind(kind) ? 'preview' : undefined} canEdit={!!onEdit} onModeChange={(next) => { if (next === 'source') onEdit?.() }} menu={<DropdownMenu>
        <DropdownMenuTrigger render={<ToolbarButton size="icon-sm" variant="ghost" aria-label={translate('tabs.more')} title={translate('tabs.more')} />}><MoreHorizontal className="size-3.5" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {actions.map((item) => <DropdownMenuItem key={item.key} disabled={item.disabled} onClick={item.onSelect}><item.icon />{item.label}</DropdownMenuItem>)}
          {onOpenExternal && <DropdownMenuItem onClick={onOpenExternal}><ExternalLink />{t('chatArea.filePreview.openExternal')}</DropdownMenuItem>}
          {READING_ZOOM[kind] ? <><DropdownMenuSeparator /><ZoomMenuRow kind={READING_ZOOM[kind]} view={zoomView} /></> : null}
        </DropdownMenuContent>
      </DropdownMenu>} /> : null)()
  function renderHeader() {
    // The tab already owns the file title and close action. A second header would repeat both.
    if (tabbed && !mobile) return null
    if (mobile) {
      // Mobile title metadata uses an extension and a known size. An unread size must not look like an empty file.
      const extension = /\.([A-Za-z0-9]{1,8})$/.exec(file.fileName)?.[1]?.toUpperCase()
      const meta = [extension, file.sizeBytes > 0 ? formatAttachmentSize(file.sizeBytes) : undefined].filter(Boolean).join(metadataSeparator())
      return <PaneHeader mobile divider title={<span className="gg-pane-title-stack">
        <h2 className="gg-pane-title">{file.fileName}</h2>
        {(meta || connection) ? <span data-testid="message-file-preview-meta" className="gg-pane-meta">
          {meta && <span>{meta}</span>}{meta && connection ? ' ' : null}{connection}</span> : null}
      </span>}
        leading={<IconButton size="lg" aria-label={t(onBack ? 'common.back' : 'common.close')} onClick={onBack ?? onClose}>{onBack ? <ChevronLeft /> : <X />}</IconButton>}
        actions={actions.map(item => <IconButton key={item.key} size="lg" aria-label={item.label} title={item.label} disabled={item.disabled} onClick={item.onSelect}><item.icon /></IconButton>)} />
    }
    return <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '16px 18px 12px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
        {onBack ? <IconButton size="md" aria-label={t('common.back')} onClick={onBack}><ChevronLeft size={18} /></IconButton> : <FileMark name={file.fileName} mime={file.mimeType} size={18} />}
        <span className="flex min-w-0 flex-col">
          <strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-primary)', fontSize: 'var(--font-title)' }}>{file.fileName}</strong>
          {connection ? <span className="flex min-w-0 text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-secondary)]">{connection}</span> : null}
        </span>
      </div>
      {annotationAction}
      <IconButton size="md" aria-label={t(onBack ? 'common.close' : 'chatArea.filePreview.close')} title={t(onBack ? 'common.close' : 'chatArea.filePreview.close')} onClick={onClose}><X size={18} /></IconButton>
    </header>
  }
  function renderActions() {
    return fileToolbar || mobile ? fileToolbar : <><div style={{ display: 'flex', gap: 8, padding: '10px 18px', flexShrink: 0 }}>
      {actions.map((item) => <Button key={item.key} variant="secondary" size="sm" aria-label={item.label} title={item.label} disabled={item.disabled} onClick={item.onSelect}><item.icon size={15} />{item.label}</Button>)}
      {onOpenExternal ? <Button variant="secondary" size="sm" aria-label={t('chatArea.filePreview.openExternal')} title={t('chatArea.filePreview.openExternal')} onClick={onOpenExternal}><ExternalLink size={15} />{t('chatArea.filePreview.openExternal')}</Button> : null}
      {tabbed && connection ? <span className="flex min-w-0 items-center text-[length:var(--font-caption)] text-[var(--text-secondary)]">{connection}</span> : null}
    </div>
    {(!loading && !error || file.sizeBytes !== 0) && <div style={{ padding: '0 18px 10px', color: 'var(--text-tertiary)', fontSize: 'var(--font-caption)', flexShrink: 0 }}>{formatAttachmentSize(file.sizeBytes)}{file.mimeType ? ` (${file.mimeType})` : ''}</div>}</>
  }
  function renderContent() {
    // A picture on its way: the waiting page's spinner, in the middle of the content area, until the picture replaces it —
    // no words, no progress bar (designer 2026-12-05). Only a stuck read says so.
    if (loading && kind === 'image' && loadingLabel === undefined) return <div className="relative h-full"><PageLoading since={loadingSince ?? openedAt} /></div>
    // Short local reads can finish before a loading label is useful. Keep the content area quiet until the reader exposes progress.
    if (loading) return loadingQuiet ? quietPreview : <div style={statusStyle} data-testid="message-file-preview-loading">
      {loadingLabel ?? t('chatArea.filePreview.loading')}{loadingFraction !== undefined ? <progress className="gg-progress" value={loadingFraction} max={1} /> : null}
    </div>
    const unreadable = unreadableAction ? <div>{unreadableAction}</div> : null
    // Offer a manual read again only after automatic recovery is exhausted.
    if (failure) return <div style={{ ...statusStyle, color: 'var(--danger-fg)' }}><p role="alert">{failure}</p>
      {onReadAgain ? <Button size="sm" variant="secondary" onClick={onReadAgain}>{t('chatArea.filePreview.readAgain')}</Button> : unreadable}</div>
    if (kind === 'video') return <video data-testid="message-file-preview-video" src={videoUrl} onError={event => onVideoError?.(event.currentTarget)} controls autoPlay playsInline className="block max-h-full w-full" />
    if (kind === 'unsupported') return <div style={statusStyle}>{t('chatArea.filePreview.unsupported')}{unreadable}</div>
    if (typeof content !== 'string') return null
    // The spinner stays over the picture until it is drawn whole, then the picture takes its place.
    if (kind === 'image') return <div className="relative h-full">
      <ImageRenderer file={{ path: file.fileName, content }} onError={() => setUndrawable(content)} onDrawn={() => setDrawn(content)} />
      {drawn === content ? null : <PageLoading since={loadingSince ?? openedAt} />}
    </div>
    if (!isTextKind(kind)) return null
    return kind === 'text' && /\.csv$/i.test(file.fileName) ? <CsvTable content={content} /> : <FileTextContent key={content} content={content} kind={kind} selectable={selectable} style={{ padding: fileToolbar ? '4px 18px 16px' : '16px 18px', zoom }} />
  }
  return <FileZoomViewContext.Provider value={zoomView}>
    <aside ref={viewerRef} data-testid="message-file-preview-panel" data-preview-kind={kind} style={{ width: fullWidth ? '100%' : 'clamp(380px, 38vw, 520px)', height: '100%', flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderLeft: fullWidth ? undefined : '1px solid var(--border-subtle)', background: 'var(--bg-primary)' }}>
      {renderHeader()}
      {renderActions()}
      <div ref={element => { selectionRoot.current = element; textRef.current = isTextKind(kind) ? element : null }} data-file-selection style={{ flex: 1, minHeight: 0, overflow: 'auto', color: 'var(--text-primary)' }}>
        {renderContent()}
        {lazyKinds.has(kind) && !failure && <Suspense fallback={loading ? null : quietPreview}>
          <DocumentPreviewContent kind={kind} content={loading ? null : content} title={file.fileName} onOpenExternally={onOpenExternal} registerHtml={registerHtml} at={at} htmlAnnotation={htmlAnnotation && { ...htmlAnnotation, toolbar: annotationToolbar }} />
        </Suspense>}
      </div>
    </aside>
  </FileZoomViewContext.Provider>
}

const lazyKinds = new Set<DocumentPreviewKind>(['html', 'pdf', 'docx', 'pptx', 'xlsx'])
const statusStyle: React.CSSProperties = { padding: '20px 18px', color: 'var(--text-secondary)', fontSize: 'var(--font-body)', lineHeight: 1.6 }
const quietPreview = <div style={statusStyle} data-testid="message-file-preview-loading" data-quiet="" />
const isTextKind = (kind: DocumentPreviewKind) => kind === 'text' || kind === 'markdown'

function useFilePreviewCommentSelection(selectionRoot: RefObject<HTMLDivElement | null>, selectable: FileTextSelection | undefined, kind: DocumentPreviewKind, content: string | ArrayBuffer | null) {
  const commentContainer = useUiPortalContainer()
  const { conversation, file: commentFile, sends } = selectable ?? {}
  useEffect(() => {
    const body = selectionRoot.current, viewer = body?.closest('aside')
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
      const open = (at: Range | DOMRect, text: string, places: ReturnType<typeof linesPlace>[] = []) => {
        request.commentable = true
        pending = { id: request.requestId, open: () => {
          openCommentLine(conversation, at, body, { kind: 'file', file: commentFile, text, places }, commentContainer ?? null)
          if ('startContainer' in at) body.ownerDocument.getSelection()?.removeAllRanges()
        } }
      }
      if (kind === 'html' && request.htmlSelectionPoint && request.selection.text.trim()) {
        const { x, y } = request.htmlSelectionPoint, { text } = request.selection
        const frame = body.ownerDocument.elementFromPoint(x, y)
        const rect = isDom(frame, 'HTMLIFrameElement') && body.contains(frame) ? htmlSelectionRect(frame, text) : null
        open(rect ?? new DOMRect(x, y, 0, 0), text)
      } else if (isTextKind(kind) && typeof content === 'string') {
        const selected = body.ownerDocument.getSelection()
        const range = selected?.rangeCount ? selected.getRangeAt(0) : null
        const text = body.querySelector<HTMLElement>('[data-file-cite]')
        const pick = text && range && fileTextRange(text, range, content, kind)
        if (pick?.text.trim() && range) open(range.cloneRange(), pick.text, [linesPlace(pick.startLine, pick.endLine)])
      }
    }
    viewer.addEventListener(FILE_VIEWER_MENU_EVENT, receive)
    return () => viewer.removeEventListener(FILE_VIEWER_MENU_EVENT, receive)
  }, [commentContainer, commentFile, content, conversation, kind, selectionRoot, sends])
}
