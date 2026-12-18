import { useLayoutEffect, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { Markdown } from '../markdown/Markdown'
import { Button } from '../ui/Button'
import { useBackLayer } from '../ui/sheetStack'
import type { AnnotationConversation } from '@/session/shared/browser-annotation'
import { selectionMenu, type FileReference } from '@/session/shared/extensions/file-selection'
import { useLocale } from '@/i18n'
import { bindPreviewMathCopy } from '../../../preinstalled-apps/workspace/selection-lines.js'
import { fileTextRange, sourceLineRange, unseen, type FileTextRange } from './file-text-range'
import { openCommentLine } from '@renderer/features/sessions/annotations/selection-line'
import { FileSelectionMenu, type AgentSelection } from './FileSelectionMenu'
import { linesPlace, selectionCite, type SelectionCite } from './quote-preview-file'
import { useOpenWebLink } from '@/hooks/useOpenWebLink'
import { isDom } from '@shared/dom-realm'
import './file-text-content.css'

type Selection = { range: Range; quote: FileTextRange }
type FileTextKind = 'text' | 'markdown'
type SelectionGesture = { selecting: boolean; touchId: number | null; anchor: number | null; dragFrom: number | null; lines: Selection | null }

/** Conversation, file and actions offered by the native selection menu. */
export interface FileTextSelection {
  conversation: AnnotationConversation | null
  file: FileReference | null
  cite: (cite: SelectionCite) => void | Promise<void>
  sends: boolean
}

function readFileSelection(element: HTMLDivElement, content: string, kind: FileTextKind, lines: Selection | null): Selection | null {
  const native = element.ownerDocument.getSelection()
  if (!native?.rangeCount || unseen(element)) return null
  const range = native.getRangeAt(0)
  const sameLines = lines && range.startContainer === lines.range.startContainer && range.startOffset === lines.range.startOffset
    && range.endContainer === lines.range.endContainer && range.endOffset === lines.range.endOffset
  const quote = sameLines ? lines.quote : fileTextRange(element, range, content, kind)
  return quote ? { range: range.cloneRange(), quote } : null
}

function useFileSelection(content: string, kind: FileTextKind, selectable?: FileTextSelection) {
  const root = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const gesture = useRef<SelectionGesture>({ selecting: false, touchId: null, anchor: null, dragFrom: null, lines: null }).current
  const close = () => { gesture.lines = null; setSelection(null) }
  useBackLayer(close, !!selection)
  useEffect(() => {
    if (kind === 'markdown' && root.current) return bindPreviewMathCopy(root.current)
  }, [kind])
  useEffect(() => {
    const element = root.current
    if (!element || !selectable) return
    const doc = element.ownerDocument
    let frame = 0
    const update = () => {
      if (!gesture.selecting) setSelection(readFileSelection(element, content, kind, gesture.lines))
    }
    const capture = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    const end = () => { gesture.selecting = false; gesture.touchId = null; gesture.dragFrom = null; capture() }
    const clicked = (event: globalThis.MouseEvent) => {
      if (gesture.touchId !== null && event.detail > 0 && 'pointerId' in event && gesture.touchId === event.pointerId) end()
    }
    doc.addEventListener('click', clicked, true)
    const listeners = Object.entries({ selectionchange: capture, pointerup: end, pointercancel: end })
    for (const [event, handler] of listeners) doc.addEventListener(event, handler)
    // Its tab hidden, the preview keeps its selection but loses its menu (it would stay over whatever is shown instead).
    const hidden = new ResizeObserver(() => { if (unseen(element)) { gesture.lines = null; setSelection(null) } })
    hidden.observe(element)
    return () => {
      hidden.disconnect()
      cancelAnimationFrame(frame)
      doc.removeEventListener('click', clicked, true)
      for (const [event, handler] of listeners) doc.removeEventListener(event, handler)
    }
  }, [content, kind, selectable, gesture])
  const select = (from: number, to: number) => {
    const element = root.current
    const quote = sourceLineRange(content, from, to)
    const [first, last] = [quote.startLine, quote.endLine].map(line => element?.querySelector(`[data-file-line="${line}"]`))
    if (!element || !first || !last) return
    const range = element.ownerDocument.createRange()
    range.setStart(first, 0)
    range.setEnd(last, last.childNodes.length)
    const native = element.ownerDocument.getSelection()
    native?.removeAllRanges()
    native?.addRange(range)
    gesture.lines = { range, quote }
    setSelection(gesture.lines)
  }
  const extendFrom = (line: number, shift: boolean) => gesture.anchor = shift ? gesture.anchor ?? line : line
  const lineEvents = (line: number) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType !== 'mouse' || event.button !== 0) return
      event.preventDefault()
      gesture.dragFrom = extendFrom(line, event.shiftKey)
      select(gesture.dragFrom, line)
    },
    onPointerEnter(event: PointerEvent<HTMLButtonElement>) {
      if (event.buttons === 1 && gesture.dragFrom !== null) select(gesture.dragFrom, line)
    },
    onClick(event: MouseEvent<HTMLButtonElement>) { if (event.detail === 0) select(extendFrom(line, event.shiftKey), line) },
  })
  const begin = (event: PointerEvent<HTMLDivElement>) => {
    if (!isDom(event.target, 'Element') || !event.target.closest('.gg-file-line-number')) gesture.lines = null
    if (event.button !== 0) return
    gesture.selecting = true
    gesture.touchId = event.pointerType === 'touch' ? event.pointerId : null
    setSelection(null)
  }
  return { root, selection, close, lineEvents, begin }
}

function renderFileSelectionMenu({ selection, root, close }: ReturnType<typeof useFileSelection>, selectable: FileTextSelection,
  items: ReturnType<typeof selectionMenu>, container: ReturnType<typeof useUiPortalContainer>, kind: FileTextKind, agent?: AgentSelection) {
  if (!selection) return null
  const { range, quote: { startLine, endLine, text } } = selection
  const { conversation, file } = selectable
  const places = [linesPlace(startLine, endLine)]
  const clearNative = () => root.current?.ownerDocument.getSelection()?.removeAllRanges()
  const cite = () => selectable.cite(selectionCite(conversation!, file!, { text, places, ...(kind === 'text' ? { code: true } : {}) }))
  const words = kind === 'markdown' ? text : range.toString()
  return <FileSelectionMenu items={items} text={words === text + '\n' ? text : words} container={container} onClose={close}
    agent={agent && words.trim() ? { label: agent.label, press: () => { agent.press(words); clearNative() } } : undefined}
    anchor={() => range.collapsed ? root.current!.querySelector(`[data-file-line="${startLine}"]`)!.parentElement!.getBoundingClientRect() : range.getBoundingClientRect()}
    onCite={() => { void cite(); clearNative() }}
    onSend={() => {
      if (conversation && file && root.current) openCommentLine(conversation, range, root.current, { kind: 'file', file, places, ...(text ? { text } : {}) }, container ?? null)
      clearNative()
    }} />
}

export function FileTextContent({ content, kind, style, selectable, titleSelection, onSelection, agent }: {
  content: string; kind: FileTextKind
  style?: CSSProperties; selectable?: FileTextSelection; titleSelection?: boolean; onSelection?: (active: boolean) => void; agent?: AgentSelection
}) {
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const openWebLink = useOpenWebLink('newTab')
  const container = useUiPortalContainer()
  const gesture = useFileSelection(content, kind, titleSelection ? undefined : selectable)
  const active = !!gesture.selection
  useLayoutEffect(() => { onSelection?.(active) }, [active, onSelection])
  const items = useMemo(() => selectable ? selectionMenu(selectable.conversation, Boolean(selectable.file), selectable.sends, resolvedLocale, true) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by value: callers hand a new object each render
    [JSON.stringify(selectable?.conversation ?? null), Boolean(selectable?.file), selectable?.sends, resolvedLocale])
  return <>
    <div ref={gesture.root} style={style} data-file-cite={selectable ? '' : undefined} onPointerDown={gesture.begin}>
      {kind === 'markdown'
        ? <Markdown trust="chat" density="comfortable" content={content} hardBreaks frontmatter sourceLines={!!selectable} onOpenLink={openWebLink} />
        : selectable ? <div className="gg-file-source">
          {content.split(/\r?\n/).map((line, index, lines) => <div className="gg-file-source-row" key={index}>
            <Button variant="ghost" size="sm" className="gg-file-line-number" data-line={index + 1}
              aria-label={t('fileCite.selectLine', { line: index + 1 })} {...gesture.lineEvents(index + 1)}>{null}</Button>
            <span data-file-line={index + 1} data-file-source-start={index + 1} data-file-source-end={index + 1}>{line}{index < lines.length - 1 ? '\n' : ''}</span>
          </div>)}
        </div> : <pre style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit', fontSize: 'var(--font-body)', lineHeight: 1.65 }}>{content}</pre>}
    </div>
    {selectable && !titleSelection && renderFileSelectionMenu(gesture, selectable, items, container, kind, agent)}
  </>
}
