// @vitest-environment jsdom
import { Editor, Node } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { closeHistory } from '@tiptap/pm/history'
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

it.each(['end', 'caret'] as const)('separates adjacent English finals at the %s, without rewriting the original draft', placement => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>Draft</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(6)
  const dictation = beginDictation(editor, placement)
  dictation.append('Meet at 3.')
  dictation.partial('Ple')
  expect(editor.getText()).toBe('DraftMeet at 3.')
  dictation.append('Please bring notes.')
  dictation.append('Room')
  dictation.append('42')
  expect(editor.getText()).toBe('DraftMeet at 3. Please bring notes. Room 42')
  dictation.restore()
  expect(editor.getText()).toBe('Draft')
})

it('preserves whitespace, punctuation and mixed Chinese and Japanese turns', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation] })
  editors.push(editor)
  const dictation = beginDictation(editor)
  for (const text of ['Hello ', 'there', ', friend.', ' Yes!', '中文。', '接着做', 'code review。', '然后', 'deploy', '到日本', '語']) {
    dictation.append(text)
  }
  expect(editor.getText()).toBe('Hello there, friend. Yes!中文。接着做code review。然后deploy到日本語')
})

it('does not space a new insertion after moving the caret or editing the previous turn', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation] })
  editors.push(editor)
  const dictation = beginDictation(editor, 'caret')
  dictation.append('ac')
  editor.commands.setTextSelection(2)
  dictation.append('b')
  editor.view.dispatch(editor.state.tr.insertText('B', 2, 3))
  dictation.append('x')
  expect(editor.getText()).toBe('aBxc')
})

it('undoes the separator with the final text', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation] })
  editors.push(editor)
  const dictation = beginDictation(editor)
  dictation.append('Hello')
  editor.view.dispatch(closeHistory(editor.state.tr))
  dictation.append('world')
  expect(editor.getText()).toBe('Hello world')
  editor.commands.undo()
  expect(editor.getText()).toBe('Hello')
})

it('tracks the original insertion point when the draft changes before the first word', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(2)
  const voice = beginDictation(editor, 'caret')
  editor.view.dispatch(editor.state.tr.insertText('前', 1))
  editor.commands.setTextSelection(1)
  expect(editor.view.dom.querySelector('.gugu-dictation-partial')).toBeNull()
  voice.partial('预览')
  expect(editor.view.dom.querySelector('p')?.textContent).toBe('前左预览右')
  voice.append('定稿')
  expect(editor.getText()).toBe('前左定稿右')
})

it('replaces only the retained voice range after a retry, preserving surrounding edits', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(2)
  const voice = beginDictation(editor, 'caret')
  voice.partial('暂定')
  voice.retain()
  expect(editor.getText()).toBe('左暂定右')
  editor.view.dispatch(editor.state.tr.insertText('前', 1))
  voice.append('完整')
  expect(editor.getText()).toBe('前左完整右')
})

it('keeps manual edits in a retained voice range when a late retry succeeds', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(2)
  const voice = beginDictation(editor, 'caret')
  voice.partial('暂定')
  voice.retain()
  editor.view.dispatch(editor.state.tr.insertText('手改', 2, 4))
  voice.append('完整')
  expect(editor.getText()).toBe('左手改右')
})
