import { electronApi, localHostLinkOpen } from '@/session/renderer/lib/electron-api'
import { SESSION_FEEDBACK_CHANNEL, type FeedbackContext, type SessionFeedback, type SessionFeedbackReading } from '../../../shared/feedback-attachments'

/**
 * What the process holding this computer's sessions adds to a feedback report. A report is often about that process, so
 * one that cannot answer never holds the form up: the report goes without its part and says why (`unavailable`).
 */
export async function readSessionFeedback(context: FeedbackContext): Promise<SessionFeedbackReading> {
  if (!localHostLinkOpen()) return { unavailable: 'The process that holds the sessions is not connected' }
  try {
    return await electronApi().invoke(SESSION_FEEDBACK_CHANNEL, context) as SessionFeedback
  } catch (error) {
    return { unavailable: String(error) }
  }
}
