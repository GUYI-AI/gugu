/**
 * 一个可选项。`optionId` 是 provider 自己的字符串（ACP `PermissionOption.optionId`），
 * `kind` 是它的提示（allow_once / reject_once / …，各家可扩展）。
 * ❌ 读侧不许自造 optionId —— 造出来的 id 发回去 agent 认不得，按钮就是个骗人的按钮。
 */
export type SettlementOption = {
  optionId: string;
  name: string;
  kind?: string;
  /** The provider's option description, shown with its label on small screens. */
  // On small screens similar labels are easy to confuse; the provider's explanation helps prevent wrong or skipped selections.
  description?: string;
};

/** 提问的一道题。`options[].optionId` 同样取 label 原文。 */
export type SettlementQuestion = {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: readonly SettlementOption[];
  /** Only its options answer it: no written answer is offered or taken. */
  choicesOnly?: true;
};

/** Single-choice accepts one label or free text. Multiple-choice accepts any picks and optional text. Skip leaves both empty. */
export type QuestionAnswer = { selected: readonly string[]; other?: string; skipped?: true };

type StoredQuestionAnswer = { selected?: unknown; other?: unknown; skipped?: unknown }

/** Validate against this exact question generation before either a native or host answer is committed. */
export function questionAnswerError(questions: readonly SettlementQuestion[], answers: readonly QuestionAnswer[]): string | null {
  if (answers.length !== questions.length) return '答案份数与题目不一致'
  for (const [index, question] of questions.entries()) {
    const error = oneAnswerError(question, answers.at(index) ?? {})
    if (error) return error
  }
  return null
}

function oneAnswerError(question: SettlementQuestion, { selected, other, skipped }: StoredQuestionAnswer): string | null {
  if (!Array.isArray(selected) || (other !== undefined && typeof other !== 'string')
    || selected.some((id: unknown) => !question.options.some((option) => option.optionId === id))) return '答案包含失效的选项'
  if (question.choicesOnly && other?.trim()) return '这道题只能从选项里选'
  if (skipped !== undefined && skipped !== true) return '跳过标记无效'
  if (skipped === true) return selected.length || other?.trim() ? '跳过的题目不能包含答案' : null
  if (new Set(selected).size !== selected.length) return '答案包含重复的选项'
  if (!question.multiSelect && selected.length > 1) return '单选题只能选择一项'
  if (!question.multiSelect && !selected.length && !other?.trim()) return '请回答每一道题'
  return null
}

/** Each question's answer in the owner's words — the picks, then what they wrote in — or `null` where they skipped it. */
export type QuestionAnswerWords = readonly (string | null)[]

export function questionAnswerWords(answers: readonly QuestionAnswer[]): QuestionAnswerWords {
  return answers.map(({ selected, other, skipped }) => skipped === true ? null : selected.concat(other?.trim() || []).join(', '))
}

/** One question after another, with the reader's own word for a skipped one. Said the same way on the group's question
 *  card and in the session's transcript. */
export function questionAnswerText(words: QuestionAnswerWords, skipped: string): string {
  return words.map((word) => word ?? skipped).join(' / ')
}

/** 读取保存的答案时只校验数据形状，不替代写入端针对具体题目的校验。 */
export function parseQuestionAnswers(value: unknown): readonly QuestionAnswer[] | null {
  if (!Array.isArray(value) || value.some((answer: StoredQuestionAnswer | null | undefined) => !answer || typeof answer !== 'object'
    || !Array.isArray(answer.selected) || answer.selected.some((selected: unknown) => typeof selected !== 'string')
    || (answer.other !== undefined && typeof answer.other !== 'string')
    || (answer.skipped !== undefined && answer.skipped !== true)
    || (answer.skipped === true && (answer.selected.length > 0 || answer.other?.trim())))) return null
  return value as QuestionAnswer[]
}

const ANSWER_DELIVERY = /^<gugu_question_answer>\n([^\n]*)\n<\/gugu_question_answer>/

/** The block the host writes, read back below: the facts for the model and the transcript, then words for the model only. */
export function questionAnswerDelivery(fact: Readonly<Record<string, unknown>>, note: string): string {
  return `<gugu_question_answer>\n${JSON.stringify(fact).replaceAll('<', '\\u003c')}\n</gugu_question_answer>\n${note}`
}

/** Codex reads the answer to a question it asked without waiting as this envelope, and its TUI closes the question on it. */
export const CODEX_QUESTION_REPLY_TAG = 'send_user_message_question_reply'
/** How a harness that asked without waiting wants the answer: its envelope's tag, and its own id for each question. */
export type QuestionReply = { tag: string; questionIds: readonly string[] }

/** What such an envelope says where there is no answer: in words for the model, read back below as the person's receipt. */
const NO_ANSWER = {
  skipped: 'Skipped: the user gave no answer to this question.',
  discuss: 'The user wants to discuss this question before answering it.',
  dismissed: 'The user dismissed this question without answering it.',
}

/**
 * The answer as the harness reads it: one line per envelope, each entry naming its question, so the model can tell which
 * one is answered. `$` and `@` are escaped outside the answer, as Codex does: it reads them in raw input as skill and file
 * mentions, and in the person's own words they should still be that.
 */
export function questionReplyText(reply: QuestionReply, questions: readonly string[],
  outcome: readonly QuestionAnswer[] | 'discuss' | 'dismissed'): string {
  const quoted = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c')
  const inert = (value: string) => quoted(value).replaceAll('$', '\\u0024').replaceAll('@', '\\u0040')
  const entries = questions.map((question, index) => {
    const answer = typeof outcome === 'string' ? NO_ANSWER[outcome]
      : outcome[index]!.skipped === true ? NO_ANSWER.skipped
        : outcome[index]!.selected.concat(outcome[index]!.other?.trim() || []).join(', ')
    return `{"answer":${quoted(answer)},"question":${inert(question)},"questionItemId":${inert(reply.questionIds[index]!)}}`
  })
  return `<${reply.tag}>\n[${entries.join(',')}]\n</${reply.tag}>`
}

const QUESTION_REPLY = new RegExp(`^<${CODEX_QUESTION_REPLY_TAG}>\\n([^\\n]*)\\n</${CODEX_QUESTION_REPLY_TAG}>$`)

/** What the owner did with a question, read back from what the host told the agent. */
export type QuestionAnswerReading = { state: 'answered'; words: QuestionAnswerWords } | { state: 'discuss' } | { state: 'withdrawn' }

/** The same envelope read back, whether Gugu sent it or the person answered in Codex's own terminal. */
function readQuestionReply(body: string): QuestionAnswerReading | undefined {
  let data: unknown
  try { data = JSON.parse(body) } catch { return undefined }
  const entries = (Array.isArray(data) ? data : [data]) as ({ answer?: unknown } | null)[]
  if (!entries.length || entries.some((entry) => typeof entry?.answer !== 'string')) return undefined
  const answers = entries.map((entry) => entry!.answer as string)
  if (answers.every((answer) => answer === NO_ANSWER.dismissed)) return { state: 'withdrawn' }
  if (answers.every((answer) => answer === NO_ANSWER.discuss)) return { state: 'discuss' }
  return { state: 'answered', words: answers.map((answer) => answer === NO_ANSWER.skipped ? null : answer) }
}

/**
 * The host's answer to an agent's question, as it reaches the session (`<gugu_question_answer>` or a harness's own reply
 * envelope, agent-question-delivery.ts), read back for the transcript. No words of any language here: whoever shows it
 * says it in the reader's. Neither block: `undefined`.
 */
export function readQuestionAnswerDelivery(text: string): QuestionAnswerReading | undefined {
  const reply = QUESTION_REPLY.exec(text)
  if (reply) return readQuestionReply(reply[1]!)
  const block = ANSWER_DELIVERY.exec(text)
  if (!block) return undefined
  let data: unknown
  try { data = JSON.parse(block[1]!) } catch { return undefined }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  const fact = data as { state?: unknown; answers?: unknown }
  if (fact.state === 'withdrawn' || fact.state === 'discuss') return { state: fact.state }
  if (fact.state !== 'answered') return undefined
  const answers = parseQuestionAnswers(fact.answers)
  return answers ? { state: 'answered', words: questionAnswerWords(answers) } : undefined
}
