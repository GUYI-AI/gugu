const fail = (code, message) => Object.assign(new Error(message), { code })
/** How both name a file of the message without downloading it first. */
export const FILE_LINK_ARGUMENT = 'file_path is the gugu-file:// link of a file in the message, read at once'

/** `phone_file_read` as both phones offer it: one name, one set of arguments. No Node import: the iPhone runs this file in JavaScriptCore. */
export const phoneFileRead = (source, rest) => ({ name: 'phone_file_read', label: 'Read task text attachment',
  description: `Read a UTF-8 text file ${source} offset is a Unicode character offset, limit is at most 32768 characters per call; continue with next_offset until eof. ${rest}`,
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

/** The iPhone's: the native side checks that the message names the file, and answers its whole text. */
export const phoneLinkedTextTool = (invoke) => ({
  ...phoneFileRead(`attached to the message you are answering. ${FILE_LINK_ARGUMENT}.`, 'Pictures, PDF, Office and other binary files are not parsed; do not claim to have read them.'),
  execute: async (callId, args, signal) => {
    const page = textPage(args)
    const answer = await invoke('phone_file_read', { file_path: args.file_path }, callId, signal)
    if (answer.ok !== true) throw fail(answer.code, answer.message)
    const characters = Array.from(answer.data.text)
    return textPageAnswer({ file_path: args.file_path, sha256: answer.data.sha256 }, { ...page, text: characters.slice(page.offset, page.offset + page.limit).join(''), total: characters.length })
  },
})
