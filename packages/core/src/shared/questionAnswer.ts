/**
 * 一个可选项。`optionId` 是 provider 自己的字符串（ACP `PermissionOption.optionId`），
 * `kind` 是它的提示（allow_once / reject_once / …，各家可扩展）。
 * ❌ 读侧不许自造 optionId —— 造出来的 id 发回去 agent 认不得，按钮就是个骗人的按钮。
 */
export type SettlementOption = {
  optionId: string;
  name: string;
  kind?: string;
  /**
   * 这一项是什么意思（AskUserQuestion 的 `options[].description`）。
   * 光有 label 时，几个选项在手机小屏上常常只差一两个词，人分不出来 ⇒ 要么点错、要么放着不点。
   */
  description?: string;
};

/** 提问的一道题。`options[].optionId` 同样取 label 原文。 */
export type SettlementQuestion = {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: readonly SettlementOption[];
};

/**
 * 一道题怎么答:选中的 label,外加(可选)自己写的一段话。
 * 单选:恰好一个 label,或者只有 `other`;多选:零到全部 label,外加可选的 `other`。显式跳过时 `selected` 为空且不填 `other`。
 */
export type QuestionAnswer = { selected: readonly string[]; other?: string; skipped?: true };

function unskippedAnswerError(question: SettlementQuestion, answer: QuestionAnswer): string | null {
  if (new Set(answer.selected).size !== answer.selected.length) return '答案包含重复的选项'
  if (!question.multiSelect && answer.selected.length > 1) return '单选题只能选择一项'
  if (!question.multiSelect && !answer.selected.length && !answer.other?.trim()) return '请回答每一道题'
  return null
}

/** Validate against this exact question generation before either a native or host answer is committed. */
export function questionAnswerError(questions: readonly SettlementQuestion[], answers: readonly QuestionAnswer[]): string | null {
  if (answers.length !== questions.length) return '答案份数与题目不一致'
  for (const [index, question] of questions.entries()) {
    const answer = answers[index]
    if (!answer || !Array.isArray(answer.selected) || (answer.other !== undefined && typeof answer.other !== 'string')
      || answer.selected.some((id: unknown) => !question.options.some((option) => option.optionId === id))) return '答案包含失效的选项'
    if (answer.skipped !== undefined && answer.skipped !== true) return '跳过标记无效'
    if (answer.skipped === true) {
      if (answer.selected.length || answer.other?.trim()) return '跳过的题目不能包含答案'
      continue
    }
    const error = unskippedAnswerError(question, answer)
    if (error !== null) return error
  }
  return null
}

/** An answer in the owner's words — the picks, then what they wrote in; one question after another. Said the same way
 *  on the group's question card and in the session's transcript. */
export function questionAnswerText(answers: readonly QuestionAnswer[]): string {
  return answers.map((answer) => answer.skipped === true ? '（已跳过）' : [...(answer.selected ?? []), ...(answer.other?.trim() ? [answer.other.trim()] : [])].join(', ')).join(' / ')
}

type StoredQuestionAnswer = { selected?: unknown; other?: unknown; skipped?: unknown }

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
  const answers = parseQuestionAnswers(fact.answers)
  return fact.state === 'answered' && answers ? { answer: questionAnswerText(answers) } : undefined
}
