import { CN_BUILD } from '@gugu/core/shared/region'

/** The China edition marks AI-written text that leaves the app through a copy (标识办法 art. 4). */
export function withAiNote(text: string, byAi: boolean | undefined, note: string): string {
  return CN_BUILD && byAi && text.trim() ? `${text}\n${note}` : text
}

/** A fenced block's body, or an inline code span's. */
const CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n? {0,3}\1[`~]*[ \t]*$|`([^`\n]+)`/gm

/** The code of words that are nothing but code; null when there are other words. */
function codeOnly(text: string): string | null {
  const code = [...text.matchAll(CODE)].map((found) => found[2] ?? found[3])
  return code.length && !text.replace(CODE, '').trim() ? code.join('\n') : null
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
