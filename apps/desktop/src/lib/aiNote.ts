import { CN_BUILD } from '@gugu/core/shared/region'

/** The China edition marks AI-written text that leaves the app through a copy (标识办法 art. 4). */
export function withAiNote(text: string, byAi: boolean | undefined, note: string): string {
  return CN_BUILD && byAi && text.trim() ? `${text}\n${note}` : text
}

const QUOTE = /^ {0,3}>[ \t]?/
const ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/
const FENCE = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})[^`]*$/
const SPANS = /`[^`]+`/g

/**
 * The code of words that are nothing but code: fenced or indented blocks and inline spans, in a list or a quote too.
 * Null when there are other words.
 */
function codeOnly(text: string): string | null {
  const code: string[] = []
  let fence: { mark: string; indent: number; quoted: number } | null = null
  // Under a list item, an indented line is that item's text, not an indented block.
  let listed = false
  // Blank lines belong to an indented block only when more of it follows them.
  let indented = false
  let blank = 0
  for (const raw of text.split('\n')) {
    // Inside a fence only the quote levels it opened in are markers: a further `>` is the code's own.
    let line = raw
    let quoted = 0
    while (quoted < (fence?.quoted ?? Infinity) && QUOTE.test(line)) {
      line = line.replace(QUOTE, '')
      quoted += 1
    }
    if (fence && quoted < fence.quoted) fence = null // the quote ended, and its fence with it
    if (fence) {
      if (line.trim().startsWith(fence.mark) && !line.trim().replaceAll(fence.mark[0]!, '')) fence = null
      else code.push(line.replace(new RegExp(`^ {0,${fence.indent}}`), ''))
      continue
    }
    const opened = FENCE.exec(line)
    if (opened) {
      indented = false
      blank = 0
      fence = { indent: opened[1]!.length, mark: opened[2]!, quoted }
      continue
    }
    if (!line.trim()) {
      if (indented) blank += 1
      continue
    }
    listed ||= ITEM.test(line)
    if (!listed && /^(?: {4}|\t)/.test(line)) {
      code.push(...Array<string>(blank).fill(''), line.replace(/^(?: {4}|\t)/, ''))
      indented = true
      blank = 0
      continue
    }
    indented = false
    blank = 0
    const words = line.replace(ITEM, '')
    if (words.replace(SPANS, '').trim()) return null
    code.push(...[...words.matchAll(SPANS)].map((span) => span[0].slice(1, -1)))
  }
  return code.length ? code.join('\n').replace(/\n+$/, '') : null
}

/** Whether every picked word sits in a code block or inline code. */
function pickedCode(range: Range): boolean {
  const root = range.commonAncestorContainer
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let found = false
  for (let node: Node | null = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text
    const picked = range.intersectsNode(text) && text.data.slice(text === range.startContainer ? range.startOffset : 0, text === range.endContainer ? range.endOffset : text.length).trim()
    if (!picked) continue
    if (!text.parentElement?.closest('pre, code')) return false
    found = true
  }
  return found
}

/**
 * What a copy action puts on the clipboard. Words carry the note, whole or picked; code pastes as it is, so it runs.
 * `picked`: the selection being copied (null when it is not known); absent for a whole message.
 */
export function aiCopyText(text: string, byAi: boolean | undefined, note: string, picked?: Range | null): string {
  if (!CN_BUILD || !byAi) return text
  if (picked !== undefined) return picked && pickedCode(picked) ? text : withAiNote(text, true, note)
  return codeOnly(text) ?? withAiNote(text, true, note)
}

/**
 * Whether an agent wrote a chat message. The official support chat presents its peer as a service rather than an
 * agent (PeerControls.showAgent=false); what it writes is still AI-written and is still labelled.
 */
export function writtenByAgent(msg: { is_mine?: boolean; sent_by_agent?: boolean | null }, memberType: string | undefined, isAgent: boolean | undefined): boolean {
  return !!msg.sent_by_agent || memberType === 'agent' || (!msg.is_mine && !!isAgent)
}
