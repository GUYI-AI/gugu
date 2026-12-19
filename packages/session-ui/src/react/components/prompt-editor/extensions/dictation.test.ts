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
  dictation.partial(['临时文字'])
  expect(editor.getJSON()).toEqual(before)
  expect(editor.view.dom.querySelector('.gugu-dictation-partial')?.textContent).toBe('临时文字')
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)))
  editor.commands.insertContent('改过')
  const edited = editor.getText(), caret = editor.state.selection.from
  dictation.append(['追加。'])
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
  dictation.partial(['暂'])
  expect(editor.getText()).toBe('左右')
  expect(editor.view.dom.querySelector('p')?.textContent).toBe('左暂右')
  editor.view.dispatch(editor.state.tr.insertText('前', 1))
  dictation.partial(['识别中'])
  expect(editor.view.dom.querySelector('p')?.textContent).toBe('前左识别中右')
  dictation.append(['已确认'])
  expect(editor.getText()).toBe('前左已确认右')
  expect(editor.view.dom.querySelector('.gugu-dictation-partial')).toBeNull()
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)))
  dictation.append(['开头'])
  expect(editor.getText()).toBe('开头前左已确认右')
})

it('tracks the original insertion point when the draft changes before the first word', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(2)
  const voice = beginDictation(editor, 'caret')
  editor.view.dispatch(editor.state.tr.insertText('前', 1))
  editor.commands.setTextSelection(1)
  expect(editor.view.dom.querySelector('.gugu-dictation-partial')).toBeNull()
  voice.partial(['预览'])
  expect(editor.view.dom.querySelector('p')?.textContent).toBe('前左预览右')
  voice.append(['定稿'])
  expect(editor.getText()).toBe('前左定稿右')
})

it('replaces only the retained voice range after a retry, preserving surrounding edits', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(2)
  const voice = beginDictation(editor, 'caret')
  voice.partial(['暂定'])
  voice.retain()
  expect(editor.getText()).toBe('左暂定右')
  editor.view.dispatch(editor.state.tr.insertText('前', 1))
  voice.append(['完整'])
  expect(editor.getText()).toBe('前左完整右')
})

it('keeps manual edits in a retained voice range when a late retry succeeds', () => {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(2)
  const voice = beginDictation(editor, 'caret')
  voice.partial(['暂定'])
  voice.retain()
  editor.view.dispatch(editor.state.tr.insertText('手改', 2, 4))
  voice.append(['完整'])
  expect(editor.getText()).toBe('左手改右')
})

/** A retained preview of three segments, between two characters of an existing draft. */
function retained() {
  const editor = new Editor({ extensions: [StarterKit, Dictation], content: '<p>左右</p>' })
  editors.push(editor)
  editor.commands.setTextSelection(2)
  const voice = beginDictation(editor, 'caret')
  voice.partial(['第一段，', '第二段，', '第三'])
  voice.retain()
  expect(editor.getText()).toBe('左第一段，第二段，第三右')
  return { editor, voice }
}

it('corrects every segment except the one the user edited', () => {
  const { editor, voice } = retained()
  editor.view.dispatch(editor.state.tr.insertText('2', 7, 8))
  voice.partial(['第一段，', '第二段，', '第三', '迟到的预览'])
  voice.append(['第1段。', '第二段。', '第三段。', '停下时的话'])
  expect(editor.getText()).toBe('左第1段。第2段，第三段。停下时的话右')
})

it('leaves the caret and typed words where they are while correcting around them', () => {
  const { editor, voice } = retained()
  // Between 第一段， and 第二段，: typing here belongs to neither.
  editor.view.dispatch(editor.state.tr.insertText('手写', 6))
  editor.commands.setTextSelection(11)
  const around = () => {
    const { from } = editor.state.selection
    return [editor.state.doc.textBetween(1, from), editor.state.doc.textBetween(from, editor.state.doc.content.size - 1)]
  }
  expect(around()).toEqual(['左第一段，手写第二段', '，第三右'])
  voice.append(['第一大段。', '第二段。', '第三段'])
  expect(around()).toEqual(['左第一大段。手写第二段', '。第三段右'])
})

it('does not join lines the user split inside a segment', () => {
  const { editor, voice } = retained()
  editor.commands.setTextSelection(8)
  editor.commands.splitBlock()
  voice.append(['第一段。', '第二段。', '第三段。'])
  expect(editor.getText({ blockSeparator: '|' })).toBe('左第一段。第二|段，第三段。右')
})

it('writes nothing when the finals match the preview, and removes a segment that came to nothing', () => {
  const { editor, voice } = retained()
  const before = editor.state.doc
  voice.append(['第一段，', '第二段，', '第三'])
  expect(editor.state.doc).toBe(before)
  const other = retained()
  other.voice.append(['第一段，', '', '第三'])
  expect(other.editor.getText()).toBe('左第一段，第三右')
})
