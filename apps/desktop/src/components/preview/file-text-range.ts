// The preview's lines are read as the Files App reads its own: one reader for both.
import { previewSelectionLines } from '../../../preinstalled-apps/workspace/selection-lines.js'

export interface FileTextRange {
  startLine: number
  endLine: number
  text: string
}

function texOf(math: Element): string {
  const source = math.querySelector('.katex-mathml')
  const tex = source?.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? source?.textContent ?? ''
  return math.closest('.katex-display') ? `$$${tex}$$` : `$${tex}$`
}

/** Read DOM endpoints, never search for a quote (identical paragraphs can occur on different source lines). */
export function fileTextRange(root: HTMLElement, range: Range, content: string, kind: 'text' | 'markdown'): FileTextRange | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const span = previewSelectionLines(range)
  if (!span) return null
  const [first, last] = span, lines = content.split(/\r?\n/)
  if (Math.max(first, last) > lines.length) return null
  if (kind === 'text') return { startLine: first, endLine: last, text: lines.slice(first - 1, last).join('\n') }
  const scope = range.commonAncestorContainer
  const walker = root.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  let selectedText = '', previousMath: Element | null | undefined = null
  for (let node: Node | null = scope.nodeType === Node.TEXT_NODE ? scope : walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    if (!range.intersectsNode(text)) continue
    const start = range.startContainer === text ? range.startOffset : 0
    const end = range.endContainer === text ? range.endOffset : text.length
    if (start >= end) continue
    // A formula is drawn twice (its TeX hidden, its glyphs shown): said once, whole, as its TeX.
    const math = text.parentElement?.closest('.katex')
    if (!math) selectedText += text.data.slice(start, end)
    else if (math !== previousMath) selectedText += texOf(math)
    previousMath = math
  }
  return selectedText.trim() ? { startLine: first, endLine: last, text: selectedText } : null
}

export function sourceLineRange(content: string, from: number, to: number): FileTextRange {
  const startLine = Math.min(from, to), endLine = Math.max(from, to)
  return { startLine, endLine, text: content.split(/\r?\n/).slice(startLine - 1, endLine).join('\n') }
}
