import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { TranscriptItem, TranscriptTurn } from '@gugu/session-core/acp/client'
import { agentSendOf, replyItems } from '@gugu/session-core/session-record/reply-process'
import { sentAttachmentsOf } from '@gugu/session-core/session-record/sent-attachment'
import { replyRoleOf } from '@gugu/session-core/session-record/turn-reply'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'
import { downloadBlob } from '@/lib/files/download'
import { keepFile } from '@/lib/files/keepFile'

/** The words and file names of one row of a turn; null for the work between (tools, thinking, notices). */
function saidOf(item: TranscriptItem): { mine: boolean; text: string; files: readonly { name: string }[] } | null {
  if (item.kind === 'message' && item.role === 'user') {
    return { mine: true, text: readDeliveryEnvelope(item.text)?.body ?? item.text, files: item.attachments ?? [] }
  }
  // What the agent said is what the page draws as said: its own words, and what it sent (`replyRoleOf`).
  const role = replyRoleOf(item)
  const sent = sentAttachmentsOf(item)
  if (item.kind === 'message') return role === 'spoken' ? { mine: false, text: item.text, files: item.attachments ?? [] } : null
  if (role === 'send') return { mine: false, text: agentSendOf(item)!.text, files: sent }
  // A send with a file is drawn as its file, with the words as its caption.
  return sent.length ? { mine: false, text: sent.at(-1)!.caption ?? '', files: sent } : null
}

/** What the person and the agent said, as Markdown. */
export function phoneSessionMarkdown(title: string, turns: readonly TranscriptTurn[], me: string): string {
  const said = turns.flatMap(turn => replyItems(turn).flatMap(item => {
    const words = saidOf(item)
    if (!words) return []
    const files = words.files.map(file => `- 📎 ${file.name}`).join('\n')
    const body = [words.text.trim(), files].filter(Boolean).join('\n\n')
    return body ? [`## ${words.mine ? me : title}\n\n${body}`] : []
  }))
  return [`# ${title}`, ...said].join('\n\n') + '\n'
}

/** Reads the whole conversation from its host, however much of it the page holds, and hands it to the phone to save. */
export async function exportPhoneSession({ local, deviceId, sessionId, title, me }: {
  local: boolean; deviceId: string; sessionId: string; title: string; me: string
}): Promise<void> {
  const client = sessionTimelineClient(local)
  const first = await client.fetchSnapshot(deviceId, sessionId, client.pages.older)
  let turns = first.turns
  let more = first.hasOlder
  while (more && turns[0]) {
    const page = await client.fetchOlder(deviceId, sessionId, turns[0].id, client.pages.older)
    if (!page.turns.length) throw new Error('The host did not return the earlier part of this conversation')
    turns = [...page.turns, ...turns]
    more = page.hasOlder
  }
  const name = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim() || 'conversation'
  await keepFile([], (leave) => downloadBlob(new Blob([phoneSessionMarkdown(title, turns, me)], { type: 'text/markdown' }), `${name}.md`, leave))
}
