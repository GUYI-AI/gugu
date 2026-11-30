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
 * The source lines a preview selection's words were written on. Each run of the file's text says its own lines
 * (`data-file-source-start` / `-end`, set by the renderer's `sourceLines`); the page's text between blocks says none and is
 * never a line. Within a run, its own newlines (a paragraph's soft breaks, a code block's lines) are the source's.
 */
export function previewSelectionLines(range) {
  if (!range || range.collapsed) return null
  const scope = range.commonAncestorContainer
  const walker = scope.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  let first = null, last = null
  for (let node = scope.nodeType === Node.TEXT_NODE ? scope : walker.nextNode(); node; node = walker.nextNode()) {
    const source = node.parentElement?.closest('[data-file-source-start]')
    if (!source || !range.intersectsNode(node)) continue
    const start = node === range.startContainer ? range.startOffset : 0
    const end = node === range.endContainer ? range.endOffset : node.length
    // A selection ending before a run's first character (Chromium's paragraph selection) has picked nothing of it.
    if (start >= end) continue
    first ??= lineAt(source, node, start)
    last = [source, node, end - 1]
  }
  return first && last ? [first, lineAt(...last)] : null
}

function lineAt(source, node, offset) {
  const before = source.ownerDocument.createRange()
  before.selectNodeContents(source)
  before.setEnd(node, offset)
  const first = Number(source.dataset.fileSourceStart)
  return Math.min(Number(source.dataset.fileSourceEnd ?? first), first + (before.toString().match(/\n/g)?.length ?? 0))
}

/** The words of a preview selection: a formula once, as its TeX (`$…$`), not its drawing and its hidden source both. */
export function previewSelectionText(range) {
  const words = range.cloneContents()
  for (const math of words.querySelectorAll('.katex')) {
    // gugu's own drawing keeps the TeX as the hidden part's text; KaTeX's MathML keeps it in an annotation.
    const source = math.querySelector('.katex-mathml')
    const tex = source?.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? source?.textContent
    if (tex) math.replaceWith(math.closest('.katex-display') ? `$$${tex}$$` : `$${tex}$`)
  }
  for (const source of words.querySelectorAll('.katex-mathml')) source.remove()
  return words.textContent
}
