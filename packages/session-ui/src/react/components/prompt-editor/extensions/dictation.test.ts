// @vitest-environment jsdom
import { Editor, Node } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, expect, it } from 'vitest'
import { Dictation, beginDictation } from './dictation'
const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.destroy()))
it('keeps the editable draft and caret while appending final text, and restores the exact rich document on cancel', () => {
  const Mention = Node.create({ name: 'mention', inline: true, group: 'inline', atom: true,
    addAttributes: () => ({ id: { default: null } }), renderHTML: () => ['span', 'member'] })
  const editor = new Editor({ extensions: [StarterKit, Mention, Dictation], content: {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'member' } }, { type: 'text', text: '原文' }] }],
  } })
  editors.push(editor)
  const before = editor.getJSON(), dictation = beginDictation(editor)
  dictation.partial('临时文字')
  expect(editor.getJSON()).toEqual(before)
  expect(editor.view.dom.querySelector('.gugu-dictation-partial')?.textContent).toBe('临时文字')
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)))
  editor.commands.insertContent('改过')
  const edited = editor.getText(), caret = editor.state.selection.from
  dictation.append('追加。')
  expect(editor.getText()).toBe(edited + '追加。')
  expect(editor.state.selection.from).toBe(caret)
  dictation.restore()
  expect(editor.getJSON()).toEqual(before)
  expect(editor.view.dom.querySelector('.gugu-dictation-partial')).toBeNull()
})
