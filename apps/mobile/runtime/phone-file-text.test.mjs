import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { phoneTextFileTool } from './phone-agent-file-read.mjs'
import { phoneLinkedTextTool } from './phone-file-text.mjs'

const link = 'gugu-file://4f6dac4f-a3f2-48da-9876-d3a4567d8b64'

/** One table with a full-width yen sign, full-width brackets and rare characters, as the ways Excel and editors save text write it. */
const table = '产品,门店,金额\r\n手冲壶,朝阳（一店）,￥165186\r\n龘喆茶,㛃𬭎里,￥54300\r\n'
const saved = {
  'CSV on a Chinese computer': ['svrGtyzDxbXqLL3wtu4NCsrWs+W6+Cyzr9H0o6jSu7Xqo6kso6QxNjUxODYNCv2ThrSy6CyCMLcxmTOpMsDvLKOkNTQzMDANCg==', table, 'gb18030'],
  'CSV UTF-8': ['77u/5Lqn5ZOBLOmXqOW6lyzph5Hpop0NCuaJi+WGsuWjtizmnJ3pmLPvvIjkuIDlupfvvIks77+lMTY1MTg2DQrpvpjllobojLYs45uD8KytjumHjCzvv6U1NDMwMA0K', table, 'utf-8'],
  'Unicode Text': ['//6nTsFUCQDolZdeCQDRkZ2YDQAKAEtislH2WAkAHWczlgj/AE6XXgn/CQDl/zEANgA1ADEAOAA2AA0ACgCYn4ZVNoMJAMM2cthO38yRCQDl/zUANAAzADAAMAANAAoA', table.replaceAll(',', '\t'), 'utf-16le'],
  'Unicode Text, big-endian': ['/v9Op1TBAAmV6F6XAAmR0ZidAA0ACmJLUbJY9gAJZx2WM/8ITgBel/8JAAn/5QAxADYANQAxADgANgANAAqfmFWGgzYACTbD2HLfTpHMAAn/5QA1ADQAMwAwADAADQAK', table.replaceAll(',', '\t'), 'utf-16be'],
}

async function onAndroid(bytes, name, page = {}) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'phone-text-')))
  try {
    const file_path = join(folder, name); await writeFile(file_path, bytes)
    const agent = { agentUserId: 'agent', sessionId: 'session' }
    const file = { file_path, name, mime_type: 'text/plain', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), ownerId: 'owner', ...agent }
    const store = { state: { ownerId: 'owner', artifacts: { file } }, save: async () => undefined }
    return (await phoneTextFileTool({ agent, job: {}, store, authorize: async () => undefined }).execute('Android', { file_path, ...page })).details
  } finally { await rm(folder, { recursive: true }) }
}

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
  const tool = phoneLinkedTextTool(async () => ({ ok: false, code: 'not_granted', message: 'This file is deleted or not visible' }))
  await assert.rejects(tool.execute('other', { file_path: link }), { code: 'not_granted', message: 'This file is deleted or not visible' })
})

/** What the native decoder answers: the text, or null when the bytes are not in that encoding. Foundation keeps a byte-order mark. */
const decode = (base64, encoding) => { try { return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(Buffer.from(base64, 'base64')) } catch { return null } }
const stored = (bytes) => phoneLinkedTextTool(async () => ({ ok: true, data: { bytes: bytes.toString('base64'), firstBytes: [...bytes.subarray(0, 2)], sha256: 'sum' } }), decode)

for (const [kind, [base64, text, encoding]] of Object.entries(saved)) {
  test(`both phones read a table saved as ${kind}, and say in which encoding`, async () => {
    const bytes = Buffer.from(base64, 'base64')
    for (const read of [(await stored(bytes).execute('iPhone', { file_path: link })).details, await onAndroid(bytes, 'table.csv')]) assert.deepEqual([read.text, read.encoding], [text, encoding])
  })
}

test('a JSON list, kept as a stored file, is read on both; bytes that are no text are refused on both', async () => {
  const list = Buffer.from('[{"product":"手冲壶"}]')
  assert.equal((await stored(list).execute('iPhone', { file_path: link })).details.text, list.toString())
  assert.equal((await onAndroid(list, 'list.json')).text, list.toString())
  for (const bytes of [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0xff]), Buffer.from('a\0b'), Buffer.from([0x31, 0xff, 0xff])]) {
    await assert.rejects(stored(bytes).execute('iPhone', { file_path: link }), { code: 'unsupported' })
    await assert.rejects(onAndroid(bytes, 'table.csv'), { code: 'unsupported' })
  }
})

test('Android pages a table in another encoding across reads of the disk', async () => {
  const row = Buffer.from(saved['CSV on a Chinese computer'][0], 'base64'), bytes = Buffer.concat(Array(3000).fill(row))
  const whole = Array.from(table.repeat(3000)), page = await onAndroid(bytes, 'long.csv', { offset: 65530, limit: 100 })
  assert.equal(page.text, whole.slice(65530, 65630).join(''))
  assert.equal(page.total_chars, whole.length)
})
