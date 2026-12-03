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
};

/** Single-choice accepts one label or free text. Multiple-choice accepts any picks and optional text. Skip leaves both empty. */
export type QuestionAnswer = { selected: readonly string[]; other?: string; skipped?: true };

type StoredQuestionAnswer = { selected?: unknown; other?: unknown; skipped?: unknown }

/** Validate against this exact question generation before either a native or host answer is committed. */
export function questionAnswerError(questions: readonly SettlementQuestion[], answers: readonly QuestionAnswer[]): string | null {
  if (answers.length !== questions.length) return '答案份数与题目不一致'
  for (const [index, question] of questions.entries()) {
    const { selected, other, skipped }: StoredQuestionAnswer = answers.at(index) ?? {}
    if (!Array.isArray(selected) || (other !== undefined && typeof other !== 'string')
      || selected.some((id: unknown) => !question.options.some((option) => option.optionId === id))) return '答案包含失效的选项'
    if (skipped !== undefined && skipped !== true) return '跳过标记无效'
    if (skipped === true) {
      if (selected.length || other?.trim()) return '跳过的题目不能包含答案'
      continue
    }
    if (new Set(selected).size !== selected.length) return '答案包含重复的选项'
    if (!question.multiSelect && selected.length > 1) return '单选题只能选择一项'
    if (!question.multiSelect && !selected.length && !other?.trim()) return '请回答每一道题'
  }
  return null
}

/** An answer in the owner's words — the picks, then what they wrote in; one question after another. Said the same way
 *  on the group's question card and in the session's transcript. */
export function questionAnswerText(answers: readonly QuestionAnswer[]): string {
  return answers.map(({ selected, other, skipped }) => skipped === true ? '（已跳过）' : selected.concat(other?.trim() || []).join(', ')).join(' / ')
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

/**
 * The host's answer to an agent's question, as it reaches the session (`<gugu_question_answer>`, agent-question-delivery.ts),
 * read back for the transcript: what the owner answered, or `null` when they withdrew the question. Not that block: `undefined`.
 */
export function readQuestionAnswerDelivery(text: string): { answer: string | null } | undefined {
  const block = ANSWER_DELIVERY.exec(text)
  if (!block) return undefined
  let data: unknown
  try { data = JSON.parse(block[1]!) } catch { return undefined }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  const fact = data as { state?: unknown; answers?: unknown }
  if (fact.state === 'withdrawn') return { answer: null }
  if (fact.state === 'discuss') return { answer: '先讨论' }
  if (fact.state !== 'answered') return undefined
  const answers = parseQuestionAnswers(fact.answers)
  return answers ? { answer: questionAnswerText(answers) } : undefined
}
