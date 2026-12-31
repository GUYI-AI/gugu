import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { sessionTimelineClient } from '@/components/session-watch/sessionTimelineClient'
import { downloadBlob } from '@/lib/files/download'

/** What the person and the agent said, as Markdown; the work between (tools, thinking) is left out. */
export function phoneSessionMarkdown(title: string, turns: readonly TranscriptTurn[], me: string): string {
  const said = turns.flatMap(turn => turn.items.flatMap(item => {
    if (item.kind !== 'message') return []
    const text = item.role === 'user' ? readDeliveryEnvelope(item.text)?.body ?? item.text : item.text
    const files = (item.attachments ?? []).map(file => `- 📎 ${file.name}`).join('\n')
    const body = [text.trim(), files].filter(Boolean).join('\n\n')
    return body ? [`## ${item.role === 'user' ? me : title}\n\n${body}`] : []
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
  const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim() || 'conversation'
  await downloadBlob(new Blob([phoneSessionMarkdown(title, turns, me)], { type: 'text/markdown' }), `${name}.md`)
}
