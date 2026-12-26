import { CODEX_QUESTION_REPLY_TAG } from '../../../../core/src/shared/questionAnswer.ts'
import type { HarnessAsk } from '../harness-ask.ts'

/**
 * The questions on a native Codex item, told by shape alone: a completed item that carries questions, whatever tool,
 * model or version produced it. Today that is the `agentMessage` of `request_user_input_async`; its text holds the same
 * words and stays in the transcript. Both Codex legs read this: the app-server bridge and the terminal's connection.
 */
export function codexQuestionItem(item: unknown): HarnessAsk | null {
  const { id, questions } = (item ?? {}) as { id?: unknown; questions?: unknown }
  if (typeof id !== 'string' || !id || !Array.isArray(questions) || !questions.length) return null
  const rows = (questions as ({ title?: unknown; options?: unknown } | null)[]).map((row) => ({
    question: typeof row?.title === 'string' ? row.title.trim() : '',
    options: [...new Set((Array.isArray(row?.options) ? row.options : []).map((option) => String(option).trim()).filter(Boolean))]
      .map((label) => ({ label })),
  }))
  if (rows.some((row) => !row.question)) return null
  // Codex names each question by the tool its reply format was made for, the item and the position in it.
  const questionIds = rows.map((_, index) => JSON.stringify(['request_user_input_async', id, index]))
  return { key: id, questions: rows, reply: { tag: CODEX_QUESTION_REPLY_TAG, questionIds } }
}
