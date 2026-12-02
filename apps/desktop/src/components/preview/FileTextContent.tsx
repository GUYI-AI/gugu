import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useUiPortalContainer } from '@gugu/session-ui/react/primitives'
import { Markdown } from '../markdown/Markdown'
import { Button } from '../ui/Button'
import { useBackLayer } from '../ui/sheetStack'
import type { AnnotationConversation } from '@/session/shared/browser-annotation'
import { selectionMenu, type FileReference } from '@/session/shared/extensions/file-selection'
import { useLocale } from '@/i18n'
import { fileTextRange, sourceLineRange, type FileTextRange } from './file-text-range'
import { openCommentLine } from '@renderer/features/sessions/annotations/selection-line'
import { FileSelectionMenu } from './FileSelectionMenu'
import { linesPlace, selectionCite, type SelectionCite } from './quote-preview-file'
import { useOpenWebLink } from '@/hooks/useOpenWebLink'
import './file-text-content.css'

type Selection = { range: Range; quote: FileTextRange }
type FileTextKind = 'text' | 'markdown'
type SelectionEvents = {
  selecting: RefObject<boolean>
  dragging: RefObject<number | null>
  selectedLines: RefObject<Selection | null>
  setSelection: (selection: Selection | null) => void
}

/**
 * What a file's text preview can do with a selection: whose conversation it is and how its readers name the file
 * (file-selection.ts), where a cite goes on this platform, and whether its composer sends comments (`sends`).
 */
export interface FileTextSelection {
  conversation: AnnotationConversation | null
  file: FileReference | null
  cite: (cite: SelectionCite) => void | Promise<void>
  sends: boolean
}

/** The file's existing native selection (including touch handles) offers the host's one selection menu (FileSelectionMenu). */
export function FileTextContent({ content, kind, style, selectable }: {
  content: string
  kind: FileTextKind
  style?: CSSProperties
  selectable?: FileTextSelection
}) {
  const { t } = useTranslation('messaging')
  const { resolvedLocale } = useLocale()
  const openWebLink = useOpenWebLink('newTab')
  const container = useUiPortalContainer()
  const root = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const selecting = useRef(false)
  const lineAnchor = useRef<number | null>(null)
  const dragging = useRef<number | null>(null)
  const selectedLines = useRef<Selection | null>(null)
  const lines = content.split(/\r?\n/)
  const close = () => { selectedLines.current = null; setSelection(null) }
  useBackLayer(close, !!selection)

  useEffect(() => {
    const element = root.current
    if (!element || !selectable) return
    return listenForFileSelection(element, content, kind, { selecting, dragging, selectedLines, setSelection })
  }, [content, kind, selectable])

  const selectLines = (from: number, to: number) => {
    const selection = selectFileSourceLines(root.current, content, from, to)
    if (!selection) return
    selectedLines.current = selection
    setSelection(selection)
  }
  const items = useMemo(() => selectable ? selectionMenu(selectable.conversation, Boolean(selectable.file), selectable.sends, resolvedLocale) : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by value: callers hand a new object each render
    [JSON.stringify(selectable?.conversation ?? null), Boolean(selectable?.file), selectable?.sends, resolvedLocale])
  return <>
    <div ref={root} style={style} data-file-cite={selectable ? '' : undefined}
      onPointerDown={event => beginFileSelection(event, { selectedLines, selecting, setSelection })}>
      {kind === 'markdown'
        ? <Markdown trust="chat" density="comfortable" content={content} hardBreaks frontmatter sourceLines={!!selectable} onOpenLink={openWebLink} />
        : selectable
          ? renderFileSourceLines({ lines, lineAnchor, dragging, selectLines, t })
          : <pre style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit', fontSize: 'var(--font-body)', lineHeight: 1.65 }}>{content}</pre>}
    </div>
    {selection && selectable ? renderFileSelectionMenu({ selection, selectable, root, items, close, container, kind }) : null}
  </>
}

function beginFileSelection(event: PointerEvent<HTMLDivElement>, { selecting, selectedLines, setSelection }: Omit<SelectionEvents, 'dragging'>) {
  if (!(event.target instanceof Element) || !event.target.closest('.gg-file-line-number')) selectedLines.current = null
  if (event.button === 0) {
    selecting.current = true
    setSelection(null)
  }
}

function listenForFileSelection(element: HTMLDivElement, content: string, kind: FileTextKind, { selecting, dragging, selectedLines, setSelection }: SelectionEvents) {
  const doc = element.ownerDocument
  let frame = 0
  const capture = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (selecting.current) return
      setSelection(readFileSelection(element, doc.getSelection(), content, kind, selectedLines.current))
    })
  }
  const up = () => { selecting.current = false; dragging.current = null; capture() }
  doc.addEventListener('selectionchange', capture)
  doc.addEventListener('pointerup', up)
  doc.addEventListener('pointercancel', up)
  return () => {
    cancelAnimationFrame(frame)
    doc.removeEventListener('selectionchange', capture)
    doc.removeEventListener('pointerup', up)
    doc.removeEventListener('pointercancel', up)
  }
}

function readFileSelection(element: HTMLDivElement, selected: ReturnType<Document['getSelection']>, content: string, kind: FileTextKind, lines: Selection | null): Selection | null {
  const range = selected?.rangeCount ? selected.getRangeAt(0) : null
  const sameLines = range && lines && range.startContainer === lines.range.startContainer && range.startOffset === lines.range.startOffset
    && range.endContainer === lines.range.endContainer && range.endOffset === lines.range.endOffset
  const quote = sameLines ? lines.quote : range && fileTextRange(element, range, content, kind)
  return quote && range ? { range: range.cloneRange(), quote } : null
}

function selectFileSourceLines(element: HTMLDivElement | null, content: string, from: number, to: number): Selection | null {
  const quote = sourceLineRange(content, from, to)
  const first = element?.querySelector(`[data-file-line="${quote.startLine}"]`)
  const last = element?.querySelector(`[data-file-line="${quote.endLine}"]`)
  if (!element || !first || !last) return null
  const range = element.ownerDocument.createRange()
  range.setStart(first, 0)
  range.setEnd(last, last.childNodes.length)
  const selected = element.ownerDocument.getSelection()
  selected?.removeAllRanges()
  selected?.addRange(range)
  return { range, quote }
}

function renderFileSourceLines({ lines, lineAnchor, dragging, selectLines, t }: {
  lines: readonly string[]
  lineAnchor: RefObject<number | null>
  dragging: RefObject<number | null>
  selectLines: (from: number, to: number) => void
  t: ReturnType<typeof useTranslation<'messaging'>>['t']
}) {
  return <div className="gg-file-source">
    {lines.map((line, index) => <div className="gg-file-source-row" key={index}>
      <Button variant="ghost" size="sm" className="gg-file-line-number" data-line={index + 1}
        aria-label={t('fileCite.selectLine', { line: index + 1 })}
        onPointerDown={event => {
          if (event.pointerType !== 'mouse' || event.button !== 0) return
          event.preventDefault()
          const from = event.shiftKey ? lineAnchor.current ?? index + 1 : index + 1
          lineAnchor.current = from
          dragging.current = from
          selectLines(from, index + 1)
        }}
        onPointerEnter={event => { if (dragging.current !== null && event.buttons === 1) selectLines(dragging.current, index + 1) }}
        onClick={event => {
          if (event.detail !== 0) return
          const from = event.shiftKey ? lineAnchor.current ?? index + 1 : index + 1
          lineAnchor.current = from
          selectLines(from, index + 1)
        }}>{null}</Button>
      <span data-file-line={index + 1} data-file-source-start={index + 1} data-file-source-end={index + 1}>{line}{index < lines.length - 1 ? '\n' : ''}</span>
    </div>)}
  </div>
}

function renderFileSelectionMenu({ selection, selectable, root, items, close, container, kind }: {
  selection: Selection
  selectable: FileTextSelection
  root: RefObject<HTMLDivElement | null>
  items: ReturnType<typeof selectionMenu>
  close: () => void
  container: ReturnType<typeof useUiPortalContainer>
  kind: FileTextKind
}) {
  const { conversation, file } = selectable
  return <FileSelectionMenu items={items} text={selection.quote.text} container={container} onClose={close}
    anchor={() => selection.range.collapsed
      ? root.current!.querySelector(`[data-file-line="${selection.quote.startLine}"]`)!.parentElement!.getBoundingClientRect() : selection.range.getBoundingClientRect()}
    onCite={() => {
      const { startLine, endLine, text } = selection.quote
      const cite = selectionCite(conversation!, file!, { text, places: [linesPlace(startLine, endLine)], ...(kind === 'text' ? { code: true } : {}) })
      void selectable.cite(cite)
      root.current?.ownerDocument.getSelection()?.removeAllRanges()
    }}
    onSend={() => {
      const { quote: { startLine, endLine, text } } = selection
      if (conversation && file && root.current) openCommentLine(conversation, selection.range, root.current, { kind: 'file', file, places: [linesPlace(startLine, endLine)], ...(text ? { text } : {}) }, container ?? null)
      root.current?.ownerDocument.getSelection()?.removeAllRanges()
    }} />
}
