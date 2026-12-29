import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

/** `end` is past anything the user has typed right behind the segment. */
interface Retained { from: number; to: number; end: number; text: string; edited: boolean }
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
/**
 * Write a segment's final over its preview, and `later`, words of segments that never had one, behind it.
 * In a segment the user edited, only the end that the preview never showed is written, and only if it clearly follows
 * the last words on screen. Words the user deleted, or may have typed themselves, are not written again.
 */
function correct(tr: Transaction, { from, to, end, text, edited }: Retained, final: string, later: string) {
  if (edited && from === to) return
  const typed = tr.doc.textBetween(to, end), mark = /^\p{P}/u.test(typed)
  const unmarked = (words: string) => mark ? words.replace(/\p{P}+$/u, '') : words
  const found = changes(text, /\p{P}$/u.test(text) ? final : unmarked(final))
  let unseen = found[0]?.from === text.length ? found.shift()!.text : ''
  if (edited) {
    const follows = tr.doc.textBetween(from, to).endsWith(text.slice(-2)) && (!found.length || found[0].to <= text.length - 2)
    if (!follows) unseen = ''
    found.length = 0
  }
  unseen = unmarked(unseen + later)
  if (typed && unseen.startsWith(typed)) tr.insertText(unseen.slice(typed.length), end)
  else if (unseen && (mark || !typed || !unseen.includes(typed[0]))) tr.insertText(unseen, to)
  // Last one first keeps the earlier positions valid. Writing only what differs leaves the caret in place.
  for (const change of found) {
    if (change.text) tr.insertText(change.text, from + change.from, from + change.to)
    else tr.delete(from + change.from, from + change.to)
  }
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
          return { ...previous, anchor, retained: previous.retained?.map(({ from, to, end: typedTo, text, edited }) => {
            const start = transaction.mapping.map(from, 1), end = transaction.mapping.map(to, -1)
            // The length also catches a line break, which textBetween leaves out.
            const same = end - start === text.length && transaction.doc.textBetween(start, end) === text
            return { text, from: start, to: Math.max(start, end), end: Math.max(start, transaction.mapping.map(typedTo, 1)), edited: edited || !same }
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
/**
 * Dictated words do not move the caret, so nothing else scrolls to them. Keep their newest line in view, unless the
 * user has scrolled away from it.
 */
function followNewestLine({ view }: Editor) {
  let left: number | undefined
  return (write: () => void) => {
    const box = view.dom.closest<HTMLElement>('[data-slot="composer-input"]')
    /** How far the newest line is below the visible part of the box, or above it if negative. */
    const hidden = () => {
      const line = Array.from(view.dom.querySelector('.gugu-dictation-partial')?.getClientRects() ?? []).at(-1)
      if (!box || !line) return 0
      const top = box.getBoundingClientRect().top + box.clientTop
      const leading = Math.max(0, (parseFloat(getComputedStyle(view.dom).lineHeight) || 0) - line.height) / 2
      return Math.max(0, line.bottom + leading - top - box.clientHeight) + Math.min(0, line.top - leading - top)
    }
    const follow = left === undefined || box?.scrollTop === left || Math.abs(hidden()) < 1
    write()
    if (!box || !follow) return
    box.scrollTop += hidden()
    left = box.scrollTop
  }
}
export function beginDictation(editor: Editor, placement: 'end' | 'caret' = 'end') {
  const snapshot = editor.state.doc
  const selection = editor.state.selection.toJSON()
  // The user can move the caret or edit the surrounding draft while the
  // microphone is starting. Track the original position before the first word.
  if (placement === 'caret') {
    editor.view.dispatch(editor.state.tr.setMeta(partialKey, { segments: [], anchor: caretAnchor(editor) }).setMeta('addToHistory', false))
  }
  const follow = followNewestLine(editor)
  const partial = (segments: readonly string[]) => {
    // Once retained, the preview is the user's text: only finals correct it.
    if (editor.isDestroyed || segments.some(Boolean) && partialKey.getState(editor.state)?.retained) return
    const anchor = placement === 'caret' ? caretAnchor(editor, partialKey.getState(editor.state)?.anchor) : undefined
    follow(() => editor.view.dispatch(editor.state.tr.setMeta(partialKey, segments.some(Boolean) ? { segments, anchor } : null).setMeta('addToHistory', false)))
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
      const shown = preview.segments.slice(0, preview.segments.findLastIndex(Boolean) + 1)
      const retained = shown.map(text => ({ text, from: to, to: to += text.length, end: to, edited: false }))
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
      const last = retained.length - 1
      if (retained.some(({ from, to }) => from < to)) {
        for (let index = last; index >= 0; index--) correct(tr, retained[index], segments[index], index === last ? segments.slice(last + 1).join('') : '')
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
