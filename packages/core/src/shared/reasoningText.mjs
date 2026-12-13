// @@@reasoning-text (#6830) —— Codex 的一段思考画哪份文本,全仓只有这一份判据:会话页记录源(rollout 文件)与
// 桌面适配器(app-server 条目)各自把自己的格式归一成两组纯文本,再从这里取。❌ 别在别处再挑一次。
// - 有摘要画摘要:OpenAI 家的原文只落密文,摘要才是给人看的那份。
// - 没有摘要画原文:GLM 这类只写原文(rollout 的 `reasoning_text`)、摘要为空。
// - 密文从不进这两组。
// - 每段各是一节(摘要一节以加粗小标题开头),节与节之间空一行。

/** 要画的文本;两组都没有字 → null(这一段不画)。 */
export function codexReasoningText(summary, raw) {
  const texts = (parts) => parts.filter((part) => typeof part === 'string' && part.trim().length > 0)
  const summaryTexts = texts(summary)
  const shown = summaryTexts.length > 0 ? summaryTexts : texts(raw)
  return shown.length > 0 ? shown.join('\n\n') : null
}

const OPEN = '<oai-mem-citation>'
const CLOSE = '</oai-mem-citation>'

// Project the same native reply for live deltas and recorded messages. Between
// deltas remember only the nesting level and a possible split delimiter, not private data.
/** @param {string} text @param {{depth: number, tail: string}} state @param {boolean} more */
export function codexReplyText(text, state = { depth: 0, tail: '' }, more = false) {
  text = state.tail + text
  state.tail = ''
  const at = text.lastIndexOf('<')
  if (at < 0) return state.depth ? '' : text
  const tag = text.slice(at)
  const partial = tag !== OPEN && tag !== CLOSE && (OPEN.startsWith(tag) || CLOSE.startsWith(tag))
  if (partial && (more || /^<\/?oai-/.test(tag))) {
    if (more) state.tail = tag
    text = text.slice(0, at)
  }

  let shown = '', offset = 0
  for (const match of text.matchAll(/<\/?oai-mem-citation>/g)) {
    if (!state.depth) shown += text.slice(offset, match.index)
    state.depth = match[0] === OPEN ? state.depth + 1 : Math.max(0, state.depth - 1)
    offset = match.index + match[0].length
  }
  return state.depth ? shown : shown + text.slice(offset)
}
