import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phoneLinkedTextTool } from './phone-file-text.mjs'

const link = 'gugu-file://4f6dac4f-a3f2-48da-9876-d3a4567d8b64'

test('the iPhone reads an attachment a page at a time, answered as Android does, and says when there is more', async () => {
  const text = '手机😀表格\n' + 'x'.repeat(9000), asked = []
  const tool = phoneLinkedTextTool(async (name, args) => { asked.push([name, args]); return { ok: true, data: { text, sha256: 'sum' } } })
  const first = (await tool.execute('first', { file_path: link })).details
  assert.deepEqual({ ...first, text: Array.from(first.text).length }, { ok: true, file_path: link, sha256: 'sum', text: 8192, offset: 0, next_offset: 8192, total_chars: Array.from(text).length, eof: false })
  const rest = await tool.execute('rest', { file_path: link, offset: first.next_offset, limit: 32768 })
  assert.equal(first.text + rest.details.text, text)
  assert.equal(rest.details.eof, true)
  assert.deepEqual(JSON.parse(rest.content[0].text), rest.details)
  assert.deepEqual(asked[0], ['phone_file_read', { file_path: link }])
  await assert.rejects(tool.execute('too much', { file_path: link, limit: 32769 }), { code: 'invalid_args' })
})

test('a file the phone does not read is refused in the native words', async () => {
  const tool = phoneLinkedTextTool(async () => ({ ok: false, code: 'not_granted', message: 'Only a file attached to the message' }))
  await assert.rejects(tool.execute('other', { file_path: link }), { code: 'not_granted', message: 'Only a file attached to the message' })
})
