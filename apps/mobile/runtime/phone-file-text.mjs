const fail = (code, message) => Object.assign(new Error(message), { code })
/**
 * The encodings a text file may be in, in the order to try them, by its first bytes. A mark there says UTF-16 (Excel's "Unicode
 * Text"); else it is UTF-8, or what Excel writes for a CSV on a Chinese computer, which GB 18030 reads. Each is tried strictly.
 */
const textEncodings = ([a, b]) => a === 0xff && b === 0xfe ? ['utf-16le'] : a === 0xfe && b === 0xff ? ['utf-16be'] : ['utf-8', 'gb18030']

/** What `read` makes of a file in the first encoding that fits it, and that encoding; `read` answers null where one does not. */
export async function readText(firstBytes, read) {
  for (const encoding of textEncodings(firstBytes)) {
    const answer = await read(encoding)
    if (answer !== null) return { ...answer, encoding }
  }
  throw fail('unsupported', 'This file is not text, which is all this phone tool reads')
}

/** How both name a chat's file without downloading it first. */
export const FILE_LINK_ARGUMENT = 'file_path is the gugu-file:// link of a file in a message, read at once'

/** `phone_file_read` as both phones offer it: one name, one set of arguments. No Node import: the iPhone runs this file in JavaScriptCore. */
export const phoneFileRead = (source, rest) => ({ name: 'phone_file_read', label: 'Read task text attachment',
  description: `Read a text file ${source} offset is a Unicode character offset, limit is at most 32768 characters per call; continue with next_offset until eof. ${rest}`,
  parameters: { type: 'object', required: ['file_path'], properties: { file_path: { type: 'string' }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 32768 } } } })

export function textPage({ offset = 0, limit = 8192 }) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 32768) throw fail('invalid_args', 'Invalid text read offset or characters per page')
  return { offset, limit }
}

export function textPageAnswer(file, { text, offset, limit, total }) {
  const next = Math.min(total, offset + limit)
  const data = { ok: true, ...file, text, offset, next_offset: next, total_chars: total, eof: next >= total }
  return { content: [{ type: 'text', text: JSON.stringify(data) }], details: data }
}

/**
 * The iPhone's: the native side asks the server for the file as the agent, and answers its whole text, or its bytes when it is stored
 * as a file. JavaScriptCore has no TextDecoder, so `decode` is native too: the text, or no string when the bytes are not in that encoding.
 */
export const phoneLinkedTextTool = (invoke, decode) => ({
  ...phoneFileRead(`attached to a message in a chat you are in. ${FILE_LINK_ARGUMENT}.`, 'Pictures, PDF, Office and other binary files are not parsed; do not claim to have read them.'),
  execute: async (callId, args, signal) => {
    const page = textPage(args)
    const answer = await invoke('phone_file_read', { file_path: args.file_path }, callId, signal)
    if (answer.ok !== true) throw fail(answer.code, answer.message)
    const { text, bytes, firstBytes, sha256 } = answer.data
    const read = text === undefined || text === null ? await readText(firstBytes, (encoding) => { const text = decode(bytes, encoding); return typeof text === 'string' && !text.includes('\0') ? { text } : null }) : { text }
    const characters = Array.from(read.text.replace(/^\ufeff/, ''))
    return textPageAnswer({ file_path: args.file_path, sha256, ...(read.encoding && { encoding: read.encoding }) }, { ...page, text: characters.slice(page.offset, page.offset + page.limit).join(''), total: characters.length })
  },
})
