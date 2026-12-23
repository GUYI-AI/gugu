import { electronApi, localHostLinkOpen } from '@/session/renderer/lib/electron-api'
import { SESSION_FEEDBACK_CHANNEL, type FeedbackContext, type SessionFeedback, type SessionFeedbackReading } from '../../../shared/feedback-attachments'

/** The form waits for this part before it opens; a last-turns read answers well within it. */
const ANSWER_WITHIN_MS = 10_000

/**
 * What the process holding this computer's sessions adds to a feedback report. A report is often about that process, so
 * one that cannot answer never holds the form up: the report goes without its part and says why (`unavailable`).
 */
export async function readSessionFeedback(context: FeedbackContext): Promise<SessionFeedbackReading> {
  if (!localHostLinkOpen()) return { unavailable: 'The process that holds the sessions is not connected' }
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      electronApi().invoke(SESSION_FEEDBACK_CHANNEL, context) as Promise<SessionFeedback>,
      new Promise<SessionFeedbackReading>((resolve) => {
        deadline = setTimeout(() => resolve({ unavailable: `The process that holds the sessions did not answer within ${ANSWER_WITHIN_MS} ms` }), ANSWER_WITHIN_MS)
      }),
    ])
  } catch (error) {
    return { unavailable: String(error) }
  } finally {
    clearTimeout(deadline)
  }
}
