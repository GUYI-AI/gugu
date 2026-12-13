/** What a feedback report is about: whatever ids its entry had at hand (an error turn has them all, the avatar menu none). */
export type FeedbackContext = {
  sessionId?: string
  turn?: { id: string; startedAt?: number; endedAt?: number }
  /** One line the form shows under its title: which session, which turn, what error. */
  summary?: string
}
export type FeedbackItemKind = 'journal' | 'record' | 'logs'
export type FeedbackItem = { kind: FeedbackItemKind; bytes: number }
/** Gathered on this machine when the form opens; uploaded only when the person submits. The screenshot (a JPEG data URL) opens as the form's first screenshot. */
export type FeedbackAttachments = { screenshot: string | null; bundle: Uint8Array<ArrayBuffer> | null; items: FeedbackItem[] }
