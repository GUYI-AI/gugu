import { CN_BUILD } from '@gugu/core/shared/region'

/** The China edition marks AI-written text that leaves the app through a copy (标识办法 art. 4). */
export function withAiNote(text: string, byAi: boolean | undefined, note: string): string {
  return CN_BUILD && byAi && text.trim() ? `${text}\n${note}` : text
}

/**
 * Whether an agent wrote a chat message. The official support chat presents its peer as a service rather than an
 * agent (PeerControls.showAgent=false); what it writes is still AI-written and is still labelled.
 */
export function writtenByAgent(msg: { is_mine?: boolean; sent_by_agent?: boolean | null }, memberType: string | undefined, isAgent: boolean | undefined): boolean {
  return !!msg.sent_by_agent || memberType === 'agent' || (!msg.is_mine && !!isAgent)
}
