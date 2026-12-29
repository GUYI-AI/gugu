import { parseQuestionAnswers, questionAnswerText, questionAnswerWords } from '@gugu/session-core/session-record/question-answer'

/** What a settled question was answered with, in the owner's words (the same wording as the session's transcript). */
export function questionAnsweredText(optionId: string | null, skipped: string): string {
  let answers: unknown
  try { answers = optionId ? JSON.parse(optionId) : null } catch { return '' }
  const parsed = parseQuestionAnswers(answers)
  return parsed ? questionAnswerText(questionAnswerWords(parsed), skipped) : ''
}
