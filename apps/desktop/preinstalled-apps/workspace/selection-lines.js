/** Select source lines through the editor's own document and selection, with no parallel text buffer. */
export function lineNumberSelection(cm) {
  let anchor = null, dragging = false
  const select = (view, block, event) => {
    const line = view.state.doc.lineAt(block.from).number
    if (!dragging) anchor = event.shiftKey ? anchor ?? view.state.doc.lineAt(view.state.selection.main.anchor).number : line
    const first = view.state.doc.line(Math.min(anchor, line))
    const last = view.state.doc.line(Math.max(anchor, line))
    view.dispatch({ selection: { anchor: first.from, head: last.to } })
    view.focus()
    return true
  }
  return cm.view.lineNumbers({ domEventHandlers: {
    mousedown(view, block, event) { if (event.button !== 0) return false; event.preventDefault(); select(view, block, event); dragging = true; return true },
    mousemove(view, block, event) { if (!dragging || event.buttons !== 1) { dragging = false; return false } return select(view, block, event) },
    mouseup() { dragging = false; return false },
  } })
}

/**
 * The source lines a selection's words were written on, in any preview that marks its text with them (this App's
 * `gugu.markdown` with `sourceLines`, the desktop's file preview). Each run of the file's text says its own lines
 * (`data-file-source-start` / `-end`); text between blocks says none and is never a line.
 */
export function previewSelectionLines(range) {
  if (!range || range.collapsed) return null
  let first = null, last = null
  for (const [node, start, end] of selectedRuns(range)) {
    const from = sourceLineAt(node, start)
    if (from === null) continue
    first ??= from
    last = [node, end - 1]
  }
  return first === null ? null : [first, sourceLineAt(...last)]
}

/**
 * A text position's source line: its run's first line plus the run's own newlines before it (a paragraph's soft breaks,
 * a code block's lines). A code block drawn one element per line, without newline text between them
 * (`data-file-source-code`), counts those rows instead. Null outside any marked run.
 */
function sourceLineAt(node, offset) {
  const source = node.parentElement?.closest('[data-file-source-start]')
  if (!source) return null
  const first = Number(source.dataset.fileSourceStart)
  const last = Number(source.dataset.fileSourceEnd ?? first)
  if (!Number.isInteger(first) || first < 1 || !Number.isInteger(last) || last < first) return null
  if (source.hasAttribute('data-file-source-code')) {
    const code = node.parentElement.closest('code')
    let row = node.parentElement
    while (row && row.parentElement !== code) row = row.parentElement
    if (code && row && source.contains(code)) return Math.min(last, first + [...code.children].indexOf(row))
  }
  const before = source.ownerDocument.createRange()
  before.selectNodeContents(source)
  before.setEnd(node, offset)
  return Math.min(last, first + (before.toString().match(/\n/g)?.length ?? 0))
}

function* selectedRuns(range) {
  const scope = range.commonAncestorContainer
  const walker = scope.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  for (let node = scope.nodeType === Node.TEXT_NODE ? scope : walker.nextNode(); node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue
    const start = node === range.startContainer ? range.startOffset : 0
    const end = node === range.endContainer ? range.endOffset : node.length
    // A selection ending before a run's first character (Chromium's paragraph selection) has picked nothing of it.
    if (start >= end) continue
    yield [node, start, end]
  }
}

function texOf(math) {
  // gugu's own drawing keeps the TeX as the hidden part's text; KaTeX's MathML keeps it in an annotation.
  const source = math.querySelector('.katex-mathml')
  const tex = source?.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? source?.textContent ?? ''
  return math.closest('.katex-display') ? `$$${tex}$$` : `$${tex}$`
}

/** The words of a preview selection: a formula once, as its TeX (`$…$`), not its drawing and its hidden source both. */
export function previewSelectionText(range, onlyMath = false) {
  // A fragment cloned from inside a glyph may not contain the formula or its hidden TeX.
  let selectedText = '', previousMath = null, hasMath = false
  for (const [node, start, end] of selectedRuns(range)) {
    // A formula is drawn twice (its TeX hidden, its glyphs shown): said once, whole, as its TeX.
    const math = node.parentElement?.closest('.katex')
    if (!math) selectedText += node.data.slice(start, end)
    else if (math !== previousMath) { selectedText += texOf(math); hasMath = true }
    previousMath = math
  }
  return onlyMath && !hasMath ? null : selectedText
}

// System Copy may target the document, not the preview. Leave other selections to the browser.
export function bindPreviewMathCopy(root) {
  const doc = root.ownerDocument
  const copy = event => {
    const selection = doc.getSelection()
    if (event.defaultPrevented || !event.clipboardData || selection?.rangeCount !== 1 || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return
    const text = previewSelectionText(range, true)
    if (!text) return
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
  }
  doc.addEventListener('copy', copy)
  return () => doc.removeEventListener('copy', copy)
}
