import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

interface PartialDictation { text: string; anchor?: number; retainedEnd?: number; edited?: boolean }
const partialKey = new PluginKey<PartialDictation | null>('dictation-partial')

function caretAnchor(editor: Editor, current?: number): number {
  const { doc, selection } = editor.state
  return current !== undefined && doc.resolve(current).parent.inlineContent ? current : selection.head
}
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
          if (previous.retainedEnd === undefined) return { ...previous, anchor: transaction.mapping.map(previous.anchor) }
          const anchor = transaction.mapping.map(previous.anchor, 1)
          const retainedEnd = transaction.mapping.map(previous.retainedEnd, -1)
          const edited = previous.edited || retainedEnd < anchor || transaction.doc.textBetween(anchor, retainedEnd) !== previous.text
          return { ...previous, anchor, retainedEnd, edited }
        },
      },
      props: {
        decorations(state) {
          const partial = partialKey.getState(state)
          if (!partial?.text || partial.retainedEnd !== undefined) return DecorationSet.empty
          const { text, anchor = state.doc.content.size - 1 } = partial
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
    editor.view.dispatch(editor.state.tr.setMeta(partialKey, { text: '', anchor: caretAnchor(editor) }).setMeta('addToHistory', false))
  }
  let previous: { doc: typeof snapshot; end: number } | undefined
  const partial = (text: string) => {
    if (editor.isDestroyed) return
    const anchor = placement === 'caret' ? caretAnchor(editor, partialKey.getState(editor.state)?.anchor) : undefined
    editor.view.dispatch(editor.state.tr.setMeta(partialKey, text ? { text, anchor } : null).setMeta('addToHistory', false))
  }
  return {
    partial,
    // Stop makes the preview editable immediately. A late final can replace
    // only its own untouched range, preserving the surrounding draft.
    retain() {
      if (editor.isDestroyed) return false
      const preview = partialKey.getState(editor.state)
      if (!preview?.text || preview.retainedEnd !== undefined) return false
      const anchor = preview.anchor ?? editor.state.doc.content.size - 1
      editor.view.dispatch(editor.state.tr.insertText(preview.text, anchor).setMeta(partialKey,
        { ...preview, anchor, retainedEnd: anchor + preview.text.length }))
      return true
    },
    append(text: string) {
      if (editor.isDestroyed || !text) return
      const retained = partialKey.getState(editor.state)
      if (retained?.retainedEnd !== undefined) {
        const tr = editor.state.tr.setMeta(partialKey, null)
        if (!retained.edited) tr.insertText(text, retained.anchor, retained.retainedEnd)
        editor.view.dispatch(tr)
        return
      }
      const position = placement === 'caret'
        ? caretAnchor(editor, partialKey.getState(editor.state)?.anchor)
        : editor.state.doc.content.size - 1
      // Only join consecutive finals from this recording, never the existing draft or a manual edit.
      if (previous?.doc === editor.state.doc && previous.end === position && /^[\p{Script=Latin}\d]/u.test(text)) {
        text = ' ' + text
      }
      // insertText maps selection through the insertion without taking the focus.
      const tr = editor.state.tr.insertText(text, position).setMeta(partialKey, null)
      editor.view.dispatch(tr)
      previous = /[\p{Script=Latin}\d.,!?;:]$/u.test(text) ? { doc: tr.doc, end: position + text.length } : undefined
    },
    restore() {
      if (editor.isDestroyed) return
      const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, snapshot.content).setMeta(partialKey, null)
      tr.setSelection(Selection.fromJSON(tr.doc, selection))
      editor.view.dispatch(tr)
    },
  }
}
