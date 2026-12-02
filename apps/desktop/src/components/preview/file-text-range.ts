// The preview's lines are read as the Files App reads its own: one reader for both.
import { previewSelectionLines } from '../../../preinstalled-apps/workspace/selection-lines.js'

export interface FileTextRange {
  startLine: number
  endLine: number
  text: string
}

function codeRow(node: Text): Element | null {
  const code = node.parentElement?.closest('[data-streamdown="code-block-body"] code')
  if (!code) return null
  let row = node.parentElement
  while (row && row.parentElement !== code) row = row.parentElement
  return row
}

function texOf(math: Element): string {
  const source = math.querySelector('.katex-mathml')
  const tex = source?.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? source?.textContent ?? ''
  return math.closest('.katex-display') ? `$$${tex}$$` : `$${tex}$`
}

function selectedPreviewText(root: HTMLElement, range: Range): string {
  const scope = range.commonAncestorContainer
  const walker = root.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  let selectedText = '', previousRow: Element | null = null, previousMath: Element | null | undefined = null
  for (let node: Node | null = scope.nodeType === Node.TEXT_NODE ? scope : walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    if (!text.length || !range.intersectsNode(text)) continue
    const start = range.startContainer === text ? range.startOffset : 0
    const end = range.endContainer === text ? range.endOffset : text.length
    if (start >= end) continue
    const row = codeRow(text)
    if (row && previousRow && row !== previousRow) selectedText += '\n'
    // A formula is drawn twice (its TeX hidden, its glyphs shown): said once, whole, as its TeX.
    const math = text.parentElement?.closest('.katex')
    if (!math) selectedText += text.data.slice(start, end)
    else if (math !== previousMath) selectedText += texOf(math)
    previousMath = math
    previousRow = row
  }
  return selectedText
}

/** Read DOM endpoints, never search for a quote (identical paragraphs can occur on different source lines). */
export function fileTextRange(root: HTMLElement, range: Range, content: string, kind: 'text' | 'markdown'): FileTextRange | null {
  if (range.collapsed || !root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const selectedText = selectedPreviewText(root, range)
  const span = previewSelectionLines(range)
  if (!span) return null
  const [first, last] = span
  const lines = content.split(/\r?\n/)
  if (first > lines.length || last > lines.length) return null
  const selected = kind === 'text' ? lines.slice(first - 1, last).join('\n') : selectedText
  return kind === 'text' || selected.trim() ? { startLine: first, endLine: last, text: selected } : null
}

export function sourceLineRange(content: string, from: number, to: number): FileTextRange {
  const startLine = Math.min(from, to), endLine = Math.max(from, to)
  return { startLine, endLine, text: content.split(/\r?\n/).slice(startLine - 1, endLine).join('\n') }
}
