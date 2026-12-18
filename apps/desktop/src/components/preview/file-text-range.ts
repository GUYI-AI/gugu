// The preview's lines are read as the Files App reads its own: one reader for both.
import { previewSelectionLines, previewSelectionText } from '../../../preinstalled-apps/workspace/selection-lines.js'

export interface FileTextRange {
  startLine: number
  endLine: number
  text: string
}

/** Read DOM endpoints, never search for a quote (identical paragraphs can occur on different source lines). */
export function fileTextRange(root: HTMLElement, range: Range, content: string, kind: 'text' | 'markdown'): FileTextRange | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const span = previewSelectionLines(range)
  if (!span) return null
  const [first, last] = span, lines = content.split(/\r?\n/)
  if (Math.max(first, last) > lines.length) return null
  if (kind === 'text') return { startLine: first, endLine: last, text: lines.slice(first - 1, last).join('\n') }
  const selectedText = previewSelectionText(range)
  return selectedText.trim() ? { startLine: first, endLine: last, text: selectedText } : null
}

export function sourceLineRange(content: string, from: number, to: number): FileTextRange {
  const startLine = Math.min(from, to), endLine = Math.max(from, to)
  return { startLine, endLine, text: content.split(/\r?\n/).slice(startLine - 1, endLine).join('\n') }
}

/** A preview that is not shown (its tab hidden: content-visibility) has no selection on screen, so no menu. jsdom has no checkVisibility. */
export const unseen = (element: HTMLElement) => element.checkVisibility?.() === false
