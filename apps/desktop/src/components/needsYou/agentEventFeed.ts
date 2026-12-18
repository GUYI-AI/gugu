import { parseAgentStatusView } from '@gugu/core/shared/agentStatus'
import { presentAgentStatus } from '@gugu/core/shared/agentStatusPresentation'
import { agentStatusText } from '@/lib/agentStatusText'
import { rendererLogger } from '@/lib/log'
import { addEntry, batchEntries, journalCursor, setJournalCursor } from '@/lib/notification-center'
import { ATTENTION_CURSOR_AHEAD, type AttentionEvent, type AttentionPage } from '@/session/shared/core/sessions/attentionEvents'

const bellLog = rendererLogger('needs-you/agent-events')

/** Reads a host's journal after `after` (null: this bell has not met it): `sessions.attentionEvents` on that device. */
export type ReadJournal = (after: number | null) => Promise<AttentionPage>

/** The words of the event itself: the status it was, not what the session is now. */
const wordsOf = (event: AttentionEvent) =>
  agentStatusText(presentAgentStatus({ reading: parseAgentStatusView({ status: event.status, detail: event.detail }), unseen: true }).label)

/**
 * One notification per failure or wait the host recorded, at its own time. What happened before this bell met the host,
 * and what the host wrote as already seen (an acknowledged quota repeat) or before hosts said (`unseen` null), is born read.
 */
function addEvents(deviceId: string, page: AttentionPage, met: boolean): void {
  batchEntries(() => {
    for (const event of page.events) {
      addEntry({ key: `agent:${deviceId}/${event.event_id}`, kind: 'agent', title: event.title ?? '', detail: wordsOf(event),
        tone: event.status === 'error' ? 'error' : 'needs_user', at: event.at, read: !met || event.unseen !== true,
        agent: { userId: event.agentUserId ?? undefined, deviceId, sessionId: event.session_id } })
    }
    setJournalCursor(deviceId, page.cursor)
  })
}

const reading = new Map<string, { again: boolean }>()

/**
 * Brings the bell up to date with one host's journal, from where it left off. One read per device at a time; a change
 * during it reads again right after. A cursor the host does not have (its journal was replaced) is said and the host met
 * afresh; any other failure is the caller's to show.
 */
export async function readAgentEvents(deviceId: string, read: ReadJournal): Promise<void> {
  const running = reading.get(deviceId)
  if (running) { running.again = true; return }
  const state = { again: true }
  reading.set(deviceId, state)
  try {
    while (state.again) {
      state.again = false
      let met = journalCursor(deviceId) !== undefined
      for (let more = true; more;) {
        let page: AttentionPage
        try {
          page = await read(journalCursor(deviceId) ?? null)
        } catch (error) {
          if (!met || !String(error instanceof Error ? error.message : error).includes(ATTENTION_CURSOR_AHEAD)) throw error
          bellLog.warn({ deviceId, error: String(error instanceof Error ? error.message : error) }, 'host journal was replaced; meeting it afresh')
          setJournalCursor(deviceId, undefined)
          met = false
          continue
        }
        addEvents(deviceId, page, met)
        more = page.more
      }
    }
  } finally {
    reading.delete(deviceId)
  }
}

const failures = new Map<string, string>()
let failureText: string | null = null
const failureListeners = new Set<() => void>()
function setFailure(deviceId: string, words: string | null): void {
  if (words === null ? !failures.delete(deviceId) : failures.get(deviceId) === words) return
  if (words !== null) failures.set(deviceId, words)
  failureText = failures.size ? [...failures.values()].join('\n') : null
  for (const listener of failureListeners) listener()
}

/** Reads one host's journal for the bell; a host that could not be read is said (`journalFailures`) until a read succeeds. */
export function refreshAgentEvents(deviceId: string, machine: string, read: ReadJournal): void {
  readAgentEvents(deviceId, read).then(() => setFailure(deviceId, null),
    (error: unknown) => setFailure(deviceId, `${machine}: ${error instanceof Error ? error.message : String(error)}`))
}

/** The hosts whose journal could not be read, in words (null: none), for `useSyncExternalStore`. */
export const journalFailures = {
  read: (): string | null => failureText,
  subscribe(listener: () => void): () => void {
    failureListeners.add(listener)
    return () => { failureListeners.delete(listener) }
  },
}
