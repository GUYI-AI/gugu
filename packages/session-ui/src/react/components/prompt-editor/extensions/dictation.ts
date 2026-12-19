import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, Selection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

interface Retained { from: number; to: number; text: string; edited: boolean }
interface PartialDictation { segments: readonly string[]; anchor?: number; retained?: Retained[] }
const partialKey = new PluginKey<PartialDictation | null>('dictation-partial')

function caretAnchor(editor: Editor, current?: number): number {
  const { doc, selection } = editor.state
  return current !== undefined && doc.resolve(current).parent.inlineContent ? current : selection.head
}
/** The changes that turn `before` into `after`, last one first, by longest common subsequence. */
function changes(before: string, after: string) {
  const common = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1))
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      common[i][j] = before[i] === after[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
    }
  }
  const found: { from: number; to: number; text: string }[] = []
  let i = 0, j = 0
  while (i < before.length || j < after.length) {
    const from = i, start = j
    while ((i < before.length || j < after.length) && (i === before.length || j === after.length || before[i] !== after[j])) {
      if (j === after.length || i < before.length && common[i + 1][j] >= common[i][j + 1]) i++
      else j++
    }
    if (i > from || j > start) found.unshift({ from, to: i, text: after.slice(start, j) })
    while (i < before.length && j < after.length && before[i] === after[j]) { i++; j++ }
  }
  return found
}
function previewOf(state: EditorState) {
  const partial = partialKey.getState(state)
  return partial?.retained ? '' : partial?.segments.join('') ?? ''
}
/** The preview is not in the document, so an empty editor may still show words. */
export function hasDictationPreview(state: EditorState) { return previewOf(state) !== '' }
/** Provisional words are a decoration: excluded from serialization, undo and the editable document. */
export const Dictation = Extension.create({
  name: 'dictation',
  addProseMirrorPlugins() {
    return [new Plugin<PartialDictation | null>({
      key: partialKey,
      state: {
        init: () => null,
        apply(transaction, previous) {
          const next = transaction.getMeta(partialKey) as PartialDictation | null | undefined
          if (next !== undefined) return next
          if (previous?.anchor === undefined) return previous
          const anchor = transaction.mapping.map(previous.anchor)
          return { ...previous, anchor, retained: previous.retained?.map(({ from, to, text, edited }) => {
            const start = transaction.mapping.map(from, 1), end = transaction.mapping.map(to, -1)
            // The length also catches a line break, which textBetween leaves out.
            const same = end - start === text.length && transaction.doc.textBetween(start, end) === text
            return { text, from: start, to: Math.max(start, end), edited: edited || !same }
          }) }
        },
      },
      props: {
        decorations(state) {
          const text = previewOf(state)
          if (!text) return DecorationSet.empty
          const { anchor = state.doc.content.size - 1 } = partialKey.getState(state)!
          return DecorationSet.create(state.doc, [Decoration.widget(anchor, () => {
            const span = document.createElement('span')
            span.className = 'gugu-dictation-partial'
            span.contentEditable = 'false'; span.textContent = text
            return span
          }, { side: 1, key: text })])
        },
      },
    })]
  },
})
export function beginDictation(editor: Editor, placement: 'end' | 'caret' = 'end') {
  const snapshot = editor.state.doc
  const selection = editor.state.selection.toJSON()
  // The user can move the caret or edit the surrounding draft while the
  // microphone is starting. Track the original position before the first word.
  if (placement === 'caret') {
    editor.view.dispatch(editor.state.tr.setMeta(partialKey, { segments: [], anchor: caretAnchor(editor) }).setMeta('addToHistory', false))
  }
  const partial = (segments: readonly string[]) => {
    // Once retained, the preview is the user's text: only finals correct it.
    if (editor.isDestroyed || segments.some(Boolean) && partialKey.getState(editor.state)?.retained) return
    const anchor = placement === 'caret' ? caretAnchor(editor, partialKey.getState(editor.state)?.anchor) : undefined
    editor.view.dispatch(editor.state.tr.setMeta(partialKey, segments.some(Boolean) ? { segments, anchor } : null).setMeta('addToHistory', false))
  }
  return {
    partial,
    // Stop makes the preview editable immediately. Late finals correct only
    // segments the user has left alone, preserving the surrounding draft.
    retain() {
      if (editor.isDestroyed) return false
      const preview = partialKey.getState(editor.state)
      if (!preview?.segments.some(Boolean) || preview.retained) return false
      const anchor = preview.anchor ?? editor.state.doc.content.size - 1
      let to = anchor
      const retained = preview.segments.map(text => ({ text, from: to, to: to += text.length, edited: false }))
      editor.view.dispatch(editor.state.tr.insertText(preview.segments.join(''), anchor).setMeta(partialKey, { ...preview, anchor, retained }))
      return true
    },
    append(segments: readonly string[]) {
      if (editor.isDestroyed || !segments.some(Boolean)) return
      const preview = partialKey.getState(editor.state)
      const tr = editor.state.tr.setMeta(partialKey, null)
      if (!preview?.retained) {
        const position = placement === 'caret' ? caretAnchor(editor, preview?.anchor) : editor.state.doc.content.size - 1
        // insertText maps selection through the insertion without taking the focus.
        editor.view.dispatch(tr.insertText(segments.join(''), position))
        return
      }
      const { retained } = preview
      // Words captured while the microphone was stopping follow the last retained segment.
      const rest = segments.slice(retained.length).join('')
      if (rest) tr.insertText(rest, retained.at(-1)!.to)
      // Last one first keeps the earlier positions valid. Writing only what differs leaves the caret in place.
      for (const [index, { from, text, edited }] of [...retained.entries()].reverse()) {
        if (edited) continue
        for (const change of changes(text, segments[index])) {
          if (change.text) tr.insertText(change.text, from + change.from, from + change.to)
          else tr.delete(from + change.from, from + change.to)
        }
      }
      editor.view.dispatch(tr)
    },
    restore() {
      if (editor.isDestroyed) return
      const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, snapshot.content).setMeta(partialKey, null)
      tr.setSelection(Selection.fromJSON(tr.doc, selection))
      editor.view.dispatch(tr)
    },
  }
}
