import { Extension, type Editor } from '@tiptap/core'
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const partialKey = new PluginKey<string>('dictation-partial')
/** Provisional words are a decoration: excluded from serialization, undo and the editable document. */
export const Dictation = Extension.create({
  name: 'dictation',
  addProseMirrorPlugins() {
    return [new Plugin<string>({
      key: partialKey,
      state: { init: () => '', apply: (transaction, previous) => transaction.getMeta(partialKey) ?? previous },
      props: {
        decorations(state) {
          const text = partialKey.getState(state)
          if (!text) return DecorationSet.empty
          return DecorationSet.create(state.doc, [Decoration.widget(state.doc.content.size - 1, () => {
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
export function beginDictation(editor: Editor) {
  const snapshot = editor.state.doc
  const selection = editor.state.selection.toJSON()
  const partial = (text: string) => {
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(partialKey, text).setMeta('addToHistory', false))
  }
  return {
    partial,
    append(text: string) {
      if (editor.isDestroyed || !text) return
      const end = editor.state.doc.content.size - 1
      // insertText maps the existing caret; never focus the end or replace the document while the person edits.
      editor.view.dispatch(editor.state.tr.insertText(text, end).setMeta(partialKey, ''))
    },
    restore() {
      if (editor.isDestroyed) return
      const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, snapshot.content).setMeta(partialKey, '')
      tr.setSelection(Selection.fromJSON(tr.doc, selection))
      editor.view.dispatch(tr)
    },
  }
}
