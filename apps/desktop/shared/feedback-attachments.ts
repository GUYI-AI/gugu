/** What a feedback report is about: whatever ids its entry had at hand (an error turn has them all, the avatar menu none). */
export type FeedbackContext = {
  sessionId?: string
  turn?: { id: string; startedAt?: number; endedAt?: number }
  /** One line the form shows under its title: which session, which turn, what error. */
  summary?: string
  /** A crash report takes out keys and tokens only, in its body and its attached logs alike. */
  keysOnly?: boolean
}
/** Asks the process that holds the sessions for its part of a report (`SessionFeedback`). */
export const SESSION_FEEDBACK_CHANNEL = 'feedback:session'
/** That part: the reported session's last turns and its agent's own record, and that process's logs. Redacted. */
export type SessionFeedback = {
  pid: number
  journal: { turnId: string | null; matchedBy: 'id' | 'time' | null; turns: string[] } | null
  record: { harness: string; file: string; lines: string[] } | null
  logs: Record<string, string[]>
}
/** What the window was given of it; `unavailable`: why that process gave none, which the report carries. */
export type SessionFeedbackReading = SessionFeedback | { unavailable: string }
export type FeedbackItemKind = 'journal' | 'record' | 'logs'
export type FeedbackItem = { kind: FeedbackItemKind; bytes: number }
/** Gathered on this machine when the form opens; uploaded only when the person submits. The screenshot (a JPEG data URL) opens as the form's first screenshot. */
export type FeedbackAttachments = { screenshot: string | null; bundle: Uint8Array<ArrayBuffer> | null; items: FeedbackItem[] }
