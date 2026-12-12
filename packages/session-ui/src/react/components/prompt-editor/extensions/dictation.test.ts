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

it('replaces the mobile provisional text at the caret, including intervening edits', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)))
  const dictation = beginDictation(editor, 'caret')
  dictation.partial('暂')
  expect(editor.getText()).toBe('左右')
  expect(editor.view.dom.querySelector('p')?.textContent).toBe('左暂右')
  editor.view.dispatch(editor.state.tr.insertText('前', 1))
  dictation.partial('识别中')
  expect(editor.view.dom.querySelector('p')?.textContent).toBe('前左识别中右')
  dictation.append('已确认')
  expect(editor.getText()).toBe('前左已确认右')
  expect(editor.view.dom.querySelector('.gugu-dictation-partial')).toBeNull()
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)))
  dictation.append('开头')
  expect(editor.getText()).toBe('开头前左已确认右')
})
