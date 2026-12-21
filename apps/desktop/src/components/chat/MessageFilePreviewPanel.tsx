import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { metadataSeparator } from '@/i18n/format'
import { ChevronLeft, ExternalLink, X, MoreHorizontal, MessageSquare, Reply, SquareArrowRight } from '@/lib/icons'
import { FileMark } from '@gugu/session-ui/file-mark'
import { attachmentFileRef, formatAttachmentSize, type AttachmentMeta } from '@gugu/core/shared/ui/attachmentModels'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { PaneHeader } from '../ui/Pane'
import { useTranslation } from 'react-i18next'
import { useReleaseMediaOnUnmount } from '@/hooks/useReleaseMediaOnUnmount'
import { dismissCommentLine, openCommentLine } from '@renderer/features/sessions/annotations/selection-line'
import { FILE_VIEWER_MENU_EVENT, type FileViewerMenuRequest } from '@/session/shared/preview/file-viewer-menu'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { HTML_SELECTION_EVENT, htmlSelectionRect, htmlSelections } from '../preview/html-preview-selection'
import { fileTextRange, unseen } from '../preview/file-text-range'
import { linesPlace, selectionCite } from '../preview/quote-preview-file'
import { useLocale } from '@/i18n'
import { selectionMenu } from '@shared/extensions/file-selection'
import { ForwardMessageDialog } from './ForwardMessageDialog'
import { useAuth } from '@/store/auth'
import { useChatStoreReader, useChatStoreSelect, useChatsWhile } from '@/store/chatContext'
import { isOwnedAgent, isArchivedOwnedAgent } from '@/lib/agents/ownedAgentConversation'
import { retiredAssistant } from '@/lib/retiredAssistant'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { MobileFileContextMenu } from '../preview/MobileFileContextMenu'
import { FileTextContent, type FileTextSelection } from '../preview/FileTextContent'
import { FileSelectionMenu, type AgentSelection } from '../preview/FileSelectionMenu'
import { keysPressed } from '@renderer/lib/commands/keyboard-dispatcher'
import { bindSelectionToolbar } from '../preview/selection-toolbar-focus'
import type { HtmlPreviewAnnotationContext } from '../preview/use-html-preview-annotations'
import type { DocumentPreviewKind } from './documentPreview'
import type { MessageActionItem } from './messageActionItems'
import { lazy, Suspense, useCallback, useLayoutEffect, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'
import { PaneContext } from '@renderer/features/tabs/pane-context'
import { FileToolbar } from '@renderer/features/tabs/file-toolbar'
import { Button as ToolbarButton } from '@renderer/lib/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@renderer/lib/ui/dropdown-menu'
import { useSessionMessages } from '@renderer/localization/use-session-messages'
import { CsvTable } from '@renderer/lib/editor/csv-renderer'
import { createFileZoomView, FileZoomViewContext, useFileZoom, type FileZoomKind } from '../preview/file-content-zoom'
import { ZoomMenuRow } from '../preview/ZoomMenuRow'
import { usePinchZoom } from '@/hooks/usePinchZoom'
import { pinchZoom, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM } from '@/session/shared/preview/pinch-zoom'
import type { HtmlPreviewRegistration } from '../preview/HtmlPreviewFrame'
import type { FilePlace } from '@gugu/core/shared/ui/guguLink'
import { isDom } from '@shared/dom-realm'

// pdf.js, docx-preview and the sheet parser load with the first document opened, not with the chat.
const DocumentPreviewContent = lazy(() => import('./DocumentPreviewContent').then((m) => ({ default: m.DocumentPreviewContent })))

import { DesktopFileMenu, otherFileActions } from './DesktopFileMenu'

interface MessageFilePreviewPanelProps {
  fileSource?: import('@gugu/core/shared/ui/attachmentModels').AttachmentSource
  viewerRef?: Ref<HTMLElement>
  file: Pick<AttachmentMeta, 'fileName' | 'sizeBytes' | 'mimeType'>
  /** 视频:<video> 按需分段取的那个链接(❌ 整段读进内存)。 */
  videoUrl?: string
  onVideoError?: (video: HTMLVideoElement) => void
  /** Where the video plays from once loaded: where the line stopped it. Used once: every load is told back (`onVideoLoaded`). */
  videoStartAt?: { at: number; play: boolean }
  /** The video's metadata loaded: its format plays here. */
  onVideoLoaded?: (video: HTMLVideoElement) => void
  /** The video ran out of what it has and waits for more (`waiting`): offline, that is the line's stop. */
  onVideoWaiting?: (video: HTMLVideoElement) => void
  /** The video started or stopped playing (`play` / `pause`): what the person wants, unless the element is failing. */
  onVideoPlay?: (video: HTMLVideoElement, playing: boolean) => void
  kind: DocumentPreviewKind
  content: string | ArrayBuffer | null
  loading: boolean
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
  /** A picture drawn here, clicked: the image viewer, where a person's own open of a picture goes. */
  onOpenImage?: () => void
  // Owner 11-08 put this connection state in the header to keep the document free of an extra bar.
  connection?: ReactNode
  selectable?: FileTextSelection
  annotation?: Omit<HtmlPreviewAnnotationContext, 'toolbar'>
}
const READING_ZOOM: Partial<Record<DocumentPreviewKind, FileZoomKind>> = { markdown: 'markdown', text: 'text-code', html: 'html', pdf: 'pdf', docx: 'docx' }

export function MessageFilePreviewPanel(props: MessageFilePreviewPanelProps) {
  const { viewerRef, file, kind, content, error, mobile = false, fill = false, selectable, annotation, folders, connection,
    onEdit, actions = [], onOpenExternal, tabbed = false, onBack, onClose, loading, loadingQuiet, loadingLabel, loadingFraction,
    onReadAgain, unreadableAction, onOpenImage, videoUrl, videoStartAt, onVideoLoaded, onVideoWaiting, onVideoPlay, onVideoError, registerHtml, at } = props
  const { t } = useTranslation('messaging')
  const { translate } = useSessionMessages()
  const pane = useContext(PaneContext)?.pane, tabId = pane?.resolvedActiveTabId
  // #2567 The toolbar and viewer share this panel’s zoom. A neighboring preview must keep its own.
  const [zoomView] = useState(createFileZoomView)
  const [annotationToolbar, setAnnotationToolbar] = useState<HTMLSpanElement | null>(null)
  const htmlAnnotation = kind === 'html' && !mobile ? annotation : undefined
  const annotationAction = htmlAnnotation ? <span ref={setAnnotationToolbar} className="inline-flex" /> : null
  const [undrawable, setUndrawable] = useState<string | null>(null)
  const failure = error ?? (undrawable !== null && undrawable === content ? t('chatArea.filePreview.renderFailed') : undefined)
  const fullWidth = mobile || fill
  const textRef = useRef<HTMLDivElement>(null), selectionRoot = useRef<HTMLDivElement>(null)
  const dismiss = onBack ?? onClose
  const selection = usePreviewSelection(selectionRoot, props, dismiss, translate('apps.manageForkAction'))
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
          <DesktopFileMenu source={props.fileSource}>
            {otherFileActions(props.fileSource, actions).map((item) => <DropdownMenuItem key={item.key} disabled={item.disabled} onClick={item.onSelect}><item.icon />{item.label}</DropdownMenuItem>)}
            {onOpenExternal && <DropdownMenuItem onClick={onOpenExternal}><ExternalLink />{t('chatArea.filePreview.openExternal')}</DropdownMenuItem>}
            {READING_ZOOM[kind] ? <><DropdownMenuSeparator /><ZoomMenuRow kind={READING_ZOOM[kind]} view={zoomView} /></> : null}
          </DesktopFileMenu>
        </DropdownMenuContent>
      </DropdownMenu>} /> : null)()
  function renderMobileHeader() {
    // Mobile title metadata uses an extension and a known size. An unread size must not look like an empty file.
    const extension = /\.([A-Za-z0-9]{1,8})$/.exec(file.fileName)?.[1]?.toUpperCase()
    const meta = [extension, file.sizeBytes > 0 ? formatAttachmentSize(file.sizeBytes) : undefined].filter(Boolean).join(metadataSeparator())
    return <PaneHeader mobile data-phone-header-row="" className="gg-phone-file-head" title={selection.buttons || <span className="gg-pane-title-stack">
      <h2 className="gg-pane-title">{file.fileName}</h2>
      {(meta || connection) ? <span data-testid="message-file-preview-meta" className="gg-pane-meta">
        {meta && <span>{meta}</span>}{meta && connection ? ' ' : null}{connection}</span> : null}
    </span>}
      leading={<IconButton size="lg" aria-label={t(onBack ? 'common.back' : 'common.close')} data-phone-page-back={onBack ? '' : undefined} onClick={dismiss}>{onBack ? <ChevronLeft /> : <X />}</IconButton>}
      actions={<>{!selection.buttons && actions.map(item => <IconButton key={item.key} size="lg" aria-label={item.label} title={item.label} disabled={item.disabled} onClick={item.onSelect}><item.icon /></IconButton>)}
        {viewerRef && <MobileFileContextMenu label={translate('tabs.more')} />}</>} />
  }
  function renderHeader() {
    // The tab already owns the file title and close action. A second header would repeat both.
    if (tabbed && !mobile) return null
    if (mobile) return renderMobileHeader()
    return <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '16px 18px 12px', borderBottom: '1px solid var(--border-subtle)', flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
        {onBack ? <IconButton size="md" aria-label={t('common.back')} onClick={onBack}><ChevronLeft size={18} /></IconButton> : <FileMark name={file.fileName} mime={file.mimeType} size={18} />}
        <span className="flex min-w-0 flex-col">
          <strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--fg)', fontSize: 'var(--font-title)' }}>{file.fileName}</strong>
          {connection ? <span className="flex min-w-0 text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-secondary)]">{connection}</span> : null}
        </span>
      </div>
      {props.fileSource && attachmentFileRef(props.fileSource) && globalThis.window?.electronAPI && <DropdownMenu>
        <DropdownMenuTrigger render={<ToolbarButton size="icon-sm" variant="ghost" aria-label={translate('tabs.more')} title={translate('tabs.more')} />}><MoreHorizontal /></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DesktopFileMenu source={props.fileSource} /></DropdownMenuContent>
      </DropdownMenu>}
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
    {(!loading && !error || file.sizeBytes !== 0) && <div style={{ padding: '0 18px 10px', color: 'var(--text-secondary)', fontSize: 'var(--font-caption)', flexShrink: 0 }}>{formatAttachmentSize(file.sizeBytes)}{file.mimeType ? ` (${file.mimeType})` : ''}</div>}</>
  }
  function renderDocumentMenu() {
    return !mobile && selectable && documentKinds.has(kind) ? <DocumentSelectionMenu key={`${selection.key}:menu`} body={selectionRoot} kind={kind} content={content} selectable={selectable} agent={selection.agent} onSelection={selection.onSelection} /> : null
  }
  function renderLoading() {
    // Short local reads can finish before a loading label is useful. Keep the content area quiet until the reader exposes progress.
    return loadingQuiet ? quietPreview : <div style={statusStyle} data-testid="message-file-preview-loading">
      {loadingLabel ?? t('chatArea.filePreview.loading')}{loadingFraction !== undefined ? <progress className="gg-progress" aria-label={loadingLabel ?? t('chatArea.filePreview.loading')} value={loadingFraction} max={1} /> : null}
    </div>
  }
  function renderContent() {
    if (loading) return renderLoading()
    const unreadable = unreadableAction ? <div>{unreadableAction}</div> : null
    // Offer a manual read again only after automatic recovery is exhausted.
    if (failure) return <div style={{ ...statusStyle, color: 'var(--danger-fg)' }}><p role="alert">{failure}</p>
      {onReadAgain ? <Button size="sm" variant="secondary" onClick={onReadAgain}>{t('chatArea.filePreview.readAgain')}</Button> : unreadable}</div>
    if (kind === 'video') return <PreviewVideo src={videoUrl} startAt={videoStartAt} onLoaded={onVideoLoaded} onWaiting={onVideoWaiting} onPlay={onVideoPlay} onError={onVideoError} />
    if (kind === 'unsupported') return <div style={statusStyle}>{t('chatArea.filePreview.unsupported')}{unreadable}</div>
    if (typeof content !== 'string') return null
    if (kind === 'audio') return <PreviewAudio src={content} name={file.fileName} onError={() => setUndrawable(content)} />
    // A picture an agent opened in a tab (open_in_tab): drawn whole, the viewer one click away for zoom.
    if (kind === 'image') {
      const picture = <img data-testid="message-file-preview-image" src={content} alt={file.fileName} onError={() => setUndrawable(content)} className="max-h-full max-w-full object-contain" />
      return <div className="flex h-full w-full items-center justify-center p-4">
        {onOpenImage ? <ButtonPrimitive type="button" className="flex h-full w-full cursor-zoom-in items-center justify-center border-0 bg-transparent p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]" onClick={onOpenImage}>{picture}</ButtonPrimitive> : picture}
      </div>
    }
    if (!isTextKind(kind)) return null
    return kind === 'text' && /\.csv$/i.test(file.fileName) ? <CsvTable content={content} /> : <FileTextContent titleSelection={mobile} onSelection={selection.onSelection} agent={selection.agent} key={content} content={content} kind={kind} selectable={selectable} style={{ padding: fileToolbar ? '4px 18px 16px' : mobile && kind === 'text' ? '8px 20px' : '16px 18px', zoom }} />
  }
  return <FileZoomViewContext.Provider value={zoomView}>
    <aside ref={viewerRef} data-testid="message-file-preview-panel" data-preview-kind={kind} data-phone-text-preview={mobile && kind === 'text' ? '' : undefined} style={{ width: fullWidth ? '100%' : 'clamp(380px, 38vw, 520px)', height: '100%', flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderLeft: fullWidth ? undefined : '1px solid var(--border-subtle)', background: 'var(--bg)' }}>
      {renderHeader()}
      {selection.dialog}
      {renderActions()}
      {renderDocumentMenu()}
      <div key={selection.key} ref={element => { selectionRoot.current = element; textRef.current = isTextKind(kind) ? element : null }} data-file-selection style={{ flex: 1, minHeight: 0, overflow: 'auto', color: 'var(--fg)' }}>
        {renderContent()}
        {lazyKinds.has(kind) && !failure && <Suspense fallback={loading ? null : quietPreview}>
          <DocumentPreviewContent kind={kind} content={loading ? null : content} title={file.fileName} onOpenExternally={onOpenExternal} registerHtml={registerHtml} at={at} htmlAnnotation={htmlAnnotation && { ...htmlAnnotation, toolbar: annotationToolbar }} />
        </Suspense>}
      </div>
    </aside>
  </FileZoomViewContext.Provider>
}

const lazyKinds = new Set<DocumentPreviewKind>(['html', 'pdf', 'docx', 'pptx', 'xlsx'])
/** Documents whose words are selected as text (an html page in its frame, a pdf's text layer): the same menu as a text file's. */
const documentKinds = new Set<DocumentPreviewKind>(['html', 'pdf'])
const statusStyle: React.CSSProperties = { padding: '20px 18px', color: 'var(--text-secondary)', fontSize: 'var(--font-body)', lineHeight: 1.6 }
const quietPreview = <div style={statusStyle} data-testid="message-file-preview-loading" data-quiet="" />
const isTextKind = (kind: DocumentPreviewKind) => kind === 'text' || kind === 'markdown'

function usePreviewSelection(selectionRoot: RefObject<HTMLDivElement | null>, { selectable, kind, content, mobile }: MessageFilePreviewPanelProps, dismiss: () => void, label: string) {
  const commentContainer = useUiPortalContainer()
  const { conversation, file, sends } = selectable ?? {}
  const { resolvedLocale } = useLocale()
  const [visible, setVisible] = useState(false)
  const owner = useAuth().user?.id, read = useChatStoreReader()
  const [words, setWords] = useState('')
  const chats = useChatsWhile(!!owner && (visible || !!words))
  const peers = useChatStoreSelect(({ identitiesById, profilesById }) => chats.length ? { identitiesById, profilesById } : null)
  const { t } = useTranslation('messaging')
  const allowed = (chat: ChatItem, { identitiesById, profilesById }: NonNullable<typeof peers> = read()) => {
    const id = chat.peer_user_id ?? '', peer = identitiesById[id], retired = retiredAssistant.peek()
    return chat.kind === 'dm' && chat.status === 'active' && isOwnedAgent(peer, owner) && !isArchivedOwnedAgent(peer, profilesById[id], owner)
      && !(retired.state === 'value' && retired.value.agentId === chat.peer_user_id)
  }
  const agents = peers ? chats.filter(chat => allowed(chat, peers)) : []
  const dialog = words && <ForwardMessageDialog singleTitle={label} preview={words} topRow={false} sourceChatId="" chats={agents}
    onClose={() => setWords('')} onForward={async ([id], note) => {
      const latest = read().chats.find(chat => chat.id === id && chat.peer_user_id === agents.find(agent => agent.id === id)?.peer_user_id)
      if (!latest || !allowed(latest)) throw new Error(t('forward.failed'))
      await read().sendMessageToChat(latest.id, [words, note.text].filter(Boolean).join('\n'))
    }} />
  const key = JSON.stringify([conversation, file?.target, owner])
  // Native selection can collapse between touch-down and click; only the pressed action may use this snapshot.
  const snapshot = (id: string) => {
    const body = selectionRoot.current!
    const pick = commentTarget(kind, body, content)
    return pick && { id, pick, words: kind === 'text' ? body.ownerDocument.getSelection()!.toString() : pick.text }
  }
  type Press = NonNullable<ReturnType<typeof snapshot>> & { button: HTMLElement; pointerId: number; released: boolean; keys: number }
  const pressed = useRef<Press | null>(null)
  useLayoutEffect(() => () => { pressed.current = null; setWords(''); setVisible(false) }, [key, kind, content, mobile])
  const update = useCallback(() => {
    const body = selectionRoot.current
    setVisible(!!pressed.current || !!body && !!commentTarget(kind, body, content))
  }, [selectionRoot, kind, content])
  const cancel = useCallback(() => { if (pressed.current) { pressed.current = null; update() } }, [update])
  const active = mobile && !!conversation && !!file
  useLayoutEffect(() => {
    const body = selectionRoot.current
    if (!active || !body) return
    const listeners = new AbortController()
    const capture = { capture: true, signal: listeners.signal }
    body.ownerDocument.addEventListener('pointerdown', cancel, capture)
    body.ownerDocument.addEventListener('pointercancel', cancel, capture)
    body.ownerDocument.addEventListener('pointerup', event => {
      const tap = pressed.current
      if (!tap) return
      // Touch capture can still target the button when the finger lifted outside.
      const hit = isDom(event.target, 'Element') && event.target.hasPointerCapture(event.pointerId)
        ? body.ownerDocument.elementFromPoint(event.clientX, event.clientY) : event.target
      if (tap.pointerId !== event.pointerId || !isDom(hit, 'Node') || !tap.button.contains(hit)) cancel()
      else tap.released = true
    }, capture)
    body.ownerDocument.addEventListener('selectionchange', update, listeners)
    body.addEventListener('scroll', update, { signal: listeners.signal, capture: true })
    return () => { listeners.abort(); dismissCommentLine(body) }
  }, [active, selectionRoot, key, update, cancel])
  useEffect(() => {
    const body = selectionRoot.current, viewer = body?.closest('aside')
    if (!body || !viewer || !conversation || !file || !sends) return
    let pending: { id: string; pick: ReturnType<typeof commentTarget> } | undefined
    const receive = (event: Event) => {
      const request = (event as CustomEvent<FileViewerMenuRequest>).detail
      if (request.action === 'snapshot') {
        pending = { id: request.requestId, pick: commentTarget(kind, body, content, request) }
        if (pending.pick) request.commentable = true
      } else if (request.action === 'comment-selection') {
        const pick = pending?.id === request.requestId && pending.pick
        pending = undefined
        if (!pick) return
        openCommentLine(conversation, pick.at, body, { kind: 'file', file, text: pick.text, places: pick.places }, commentContainer ?? null)
        if ('startContainer' in pick.at) body.ownerDocument.getSelection()?.removeAllRanges()
      }
    }
    viewer.addEventListener(FILE_VIEWER_MENU_EVENT, receive)
    return () => viewer.removeEventListener(FILE_VIEWER_MENU_EVENT, receive)
  }, [commentContainer, file, content, conversation, kind, selectionRoot, sends])
  if (!mobile) return { dialog, key, onSelection: setVisible, agent: agents.length && conversation && file ? { label, press: setWords } : undefined }
  if (!visible || !conversation || !file || !selectable) return { dialog, key }
  const press = async (id: string, event: React.MouseEvent<HTMLElement>) => {
    const body = selectionRoot.current!
    const click = event.nativeEvent
    // The dispatcher counts the key even if a sheet or the editor stops it before it bubbles.
    const tap = pressed.current?.keys === keysPressed(body.ownerDocument) ? pressed.current : null
    // iOS may skip pointerup and report the touch as a mouse click with the same pointer ID.
    const pointer = 'pointerType' in click && click.pointerType
    const samePointer = pointer ? 'pointerId' in click && click.pointerId === tap?.pointerId : tap?.released
    // A key cancels the press. Only a keyboard or assistive click can start from the live selection.
    const action = tap?.button === event.currentTarget && samePointer ? tap
      : !pointer && click.detail === 0 ? snapshot(id) : null
    pressed.current = null
    if (action?.id !== id) { update(); return }
    const { pick } = action
    if (id === 'send') openCommentLine(conversation, pick.at, body, { kind: 'file', file, text: pick.text, places: pick.places }, commentContainer ?? null, 'bottom')
    if (id === 'agent') setWords(action.words)
    body.ownerDocument.getSelection()?.removeAllRanges()
    setVisible(false)
    if (id === 'cite') { await selectable.cite(selectionCite(conversation, file, pick)); dismiss() }
  }
  const items = selectionMenu(conversation, true, selectable.sends, resolvedLocale, true).filter(item => item.id !== 'copy')
  const actions = agents.length ? [...items, { id: 'agent', label }] : items
  return { dialog, key, buttons: <div ref={menu => menu ? bindSelectionToolbar(menu) : undefined} className="gg-preview-selection" role="toolbar">
    {actions.map(({ id, label }, i) => <Button key={id} tabIndex={i ? -1 : 0} variant="ghost" aria-label={label} data-file-selection-action={id}
      onPointerDown={event => {
        event.preventDefault()
        const action = snapshot(id)
        pressed.current = action && { ...action, button: event.currentTarget, pointerId: event.pointerId, released: false, keys: keysPressed(event.currentTarget.ownerDocument) }
      }} onClick={event => void press(id, event)}>
      {id === 'cite' ? <Reply /> : id === 'send' ? <MessageSquare /> : <SquareArrowRight />}<span>{label}</span>
    </Button>)}
  </div> }
}

type DocumentPick = { at: Range | DOMRect; text: string; places: [] }

/** The html frame's selection, as it last told it: its words and their box here (none while it is still being made). */
function htmlPick(body: HTMLElement): DocumentPick | null {
  const frame = [...body.querySelectorAll<HTMLIFrameElement>('iframe[data-html-preview-frame]')].find(one => getComputedStyle(one).visibility === 'visible')
  const told = frame && htmlSelections.get(frame)
  const at = told && !told.held && told.text.trim() ? htmlSelectionRect(frame, told.text) : null
  return at ? { at, text: told!.text, places: [] } : null
}

/**
 * A selection in a document drawn here on a computer: the one selection menu over it, Copy · Cite · Comment (and Agent), as
 * over a text file's (FileTextContent). Not while it is still being selected; not while the preview is hidden.
 * A pdf's words are selected in this page; an html page's in its sandboxed frame, which tells them (preview-link-script.ts).
 * A document has no lines to name: its words are the place.
 */
function DocumentSelectionMenu({ body, kind, content, selectable, agent, onSelection }: { body: RefObject<HTMLDivElement | null>; kind: DocumentPreviewKind
  content: string | ArrayBuffer | null; selectable: FileTextSelection; agent?: AgentSelection; onSelection?: (active: boolean) => void }) {
  const container = useUiPortalContainer()
  const { resolvedLocale } = useLocale()
  const [pick, setPick] = useState<DocumentPick | null>(null)
  const { conversation, file, sends } = selectable
  const items = useMemo(() => conversation ? selectionMenu(conversation, true, sends, resolvedLocale, true) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by value: callers hand a new object each render
    [JSON.stringify(conversation ?? null), sends, resolvedLocale])
  const active = !!pick
  useLayoutEffect(() => { onSelection?.(active) }, [active, onSelection])
  useEffect(() => {
    const element = body.current
    if (!element) return
    const doc = element.ownerDocument
    let held = false
    const read = () => {
      setPick(held || unseen(element) ? null : kind === 'html' ? htmlPick(element) : commentTarget(kind, element, content) as DocumentPick | null)
    }
    const listeners = new AbortController()
    const signal = listeners.signal
    // An html page's press is its frame's (the frame tells `held`): a press here on its frame may never see its release.
    const pressedHere = (event: PointerEvent) => kind !== 'html' && event.button === 0 && isDom(event.target, 'Node') && element.contains(event.target)
    doc.addEventListener('pointerdown', event => { if (pressedHere(event)) { held = true; setPick(null) } }, { capture: true, signal })
    doc.addEventListener('pointerup', () => { if (held) { held = false; read() } }, { capture: true, signal })
    doc.addEventListener('selectionchange', () => { if (kind !== 'html') read() }, { signal })
    element.addEventListener(HTML_SELECTION_EVENT, read, { signal })
    const hidden = new ResizeObserver(read)
    hidden.observe(element)
    return () => { listeners.abort(); hidden.disconnect() }
  }, [body, kind, content])
  if (!pick || !conversation || !file) return null
  const clear = () => { body.current?.ownerDocument.getSelection()?.removeAllRanges(); setPick(null) }
  return <FileSelectionMenu items={items} text={pick.text} container={container} onClose={() => setPick(null)}
    anchor={() => pick.at instanceof DOMRect ? (body.current && kind === 'html' ? htmlPick(body.current)?.at as DOMRect | undefined : undefined) ?? pick.at : pick.at.getBoundingClientRect()}
    agent={agent && { label: agent.label, press: () => { agent.press(pick.text); clear() } }}
    onCite={() => { void selectable.cite(selectionCite(conversation, file, { text: pick.text, places: [] })); clear() }}
    onSend={() => {
      if (body.current) openCommentLine(conversation, pick.at, body.current, { kind: 'file', file, places: [], text: pick.text }, container ?? null)
      clear()
    }} />
}

/** Where a selection in the preview is, what it says and which places it names: what a comment on it is about. */
function commentTarget(kind: DocumentPreviewKind, body: HTMLElement, content: string | ArrayBuffer | null, request?: FileViewerMenuRequest) {
  const selected = body.ownerDocument.getSelection()
  const text = request?.selection.text ?? selected?.toString() ?? ''
  if (kind === 'html') return request?.htmlSelectionPoint && text.trim() ? htmlCommentTarget(request.htmlSelectionPoint, text, body) : null
  const range = selected?.rangeCount ? selected.getRangeAt(0) : null
  if (!range || range.collapsed || !body.contains(range.commonAncestorContainer)) return null
  if (!request) {
    const box = range.getBoundingClientRect(), panel = body.getBoundingClientRect()
    if (box.bottom <= panel.top || box.top >= panel.bottom) return null
  }
  if (isTextKind(kind) && typeof content === 'string') {
    const cite = body.querySelector<HTMLElement>('[data-file-cite]')
    const pick = cite && fileTextRange(cite, range, content, kind)
    return pick?.text.trim() ? { at: range.cloneRange(), text: pick.text, code: kind === 'text', places: [linesPlace(pick.startLine, pick.endLine)] } : null
  }
  // A document drawn in this page (docx, pdf, pptx, xlsx) has no lines to name: its words are the place, as in html.
  return lazyKinds.has(kind) && text.trim() ? { at: range.cloneRange(), text, places: [] } : null
}

/** The html preview's selection is in its sandboxed frame: the box is found by its words, else the point it was taken at. */
function htmlCommentTarget({ x, y }: { x: number; y: number }, text: string, body: HTMLElement): { at: DOMRect; text: string; places: [] } {
  const frame = body.ownerDocument.elementFromPoint(x, y)
  const rect = isDom(frame, 'HTMLIFrameElement') && body.contains(frame) ? htmlSelectionRect(frame, text) : null
  return { at: rect ?? new DOMRect(x, y, 0, 0), text, places: [] }
}

function PreviewAudio({ src, name, onError }: { src: string; name: string; onError: () => void }) {
  const audio = useRef<HTMLAudioElement>(null)
  useReleaseMediaOnUnmount(audio)
  return <div className="p-4">
    <audio ref={audio} aria-label={name} src={src} controls preload="metadata" onError={onError} className="block w-full" />
  </div>
}

function PreviewVideo({ src, startAt, onLoaded, onWaiting, onPlay, onError }: { src: string | undefined; startAt?: { at: number; play: boolean }; onLoaded?: (video: HTMLVideoElement) => void; onWaiting?: (video: HTMLVideoElement) => void; onPlay?: (video: HTMLVideoElement, playing: boolean) => void; onError?: (video: HTMLVideoElement) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  useReleaseMediaOnUnmount(video)
  // A place is used once, and every load is told back: a renewed link later in this element keeps the place its renewal
  // restores.
  return <video ref={video} data-testid="message-file-preview-video" src={src} onLoadedMetadata={event => { if (startAt) { event.currentTarget.currentTime = startAt.at; if (!startAt.play) event.currentTarget.pause() } onLoaded?.(event.currentTarget) }} onWaiting={event => onWaiting?.(event.currentTarget)} onPlay={event => onPlay?.(event.currentTarget, true)} onPause={event => onPlay?.(event.currentTarget, false)} onError={event => onError?.(event.currentTarget)} controls autoPlay={startAt?.play !== false} playsInline className="block max-h-full w-full" />
}
