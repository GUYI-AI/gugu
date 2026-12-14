import type { Extension } from '@codemirror/state'

export function lineNumberSelection(cm: { view: typeof import('@codemirror/view') }): Extension
export function previewSelectionLines(range: Range | null | undefined): [number, number] | null
export function previewSelectionText(range: Range): string
export function bindPreviewMathCopy(root: HTMLElement): () => void
