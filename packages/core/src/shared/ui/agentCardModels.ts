import { withFileLinkLines } from './fileLinkLines'
import { parseQuestionAnswers, questionAnswerError, type SettlementQuestion } from '../questionAnswer'

export type QuestionCardResult =
  | { state: 'answered'; answers: NonNullable<ReturnType<typeof parseQuestionAnswers>> }
  | { state: 'withdrawn' | 'discuss' }
type QuestionCardSettlement = QuestionCardResult & { at: string }

/**
 * The cards a person's composer drops into a chat (gugu-dev#181「派任务」): a `content_type='card'` message whose
 * content is one of these JSON shapes. The card is the person's own message — it names no recipient and wakes nobody
 * (the cloud delivery trigger skips cards); the agent it hands the words to gets them from the host as its first turn.
 *
 * Who took the task — the agent's name, its type and its look — is a snapshot taken when the card is posted.
 * Viewers who can read the identity display its current name and avatar when available, keeping the snapshot as a fallback
 * when the identity cannot be read. The engine mark always uses the posted type: a colleague may not see an agent
 * that is still waiting to be let in, yet the card still has to identify its engine.
 */
export interface AgentCard {
  v: 1
  /** Published card messages use this discriminator across client versions. */
  type: 'task'
  /** The person's words, verbatim; the files sent with them are folder files linked after them (`fileLinkLines`). */
  text: string
  agentUserId: string
  agentName: string
  /** The agent's type (`claude-code`, `codex`, …): its engine mark. Cards posted before it was kept have none. */
  agentType?: string
  /** The agent's avatar (an image, or its look); none = drawn from its id. */
  agentAvatar?: string | null
  sessionId: string
  /** The session's project on that machine (a local id: it opens the session there, nowhere else). */
  projectId: string
  /** The machine the session runs on; another owned machine resolves it through the task directory. */
  deviceId: string
  machineLabel: string
}

/** 「已安排」: a scheduled task, set up once; its runs do not post a card each. */
interface ScheduleCard {
  v: 1
  type: 'schedule'
  text: string
  automationId: string
  /** What the person picked, as shown to them (「每天 9:00」). */
  scheduleLabel: string
  deviceId: string
  machineLabel: string
}

/**
 * 「需要你」(gugu-dev#181 ⑨): a question an agent asks its owner, posted by the agent into the group the turn came from,
 * quoting the message it answers. Its owner answers through the host settlement; the host then publishes the terminal
 * result on this original message so every reader sees the same outcome, including after reconnecting.
 */
export interface QuestionCard {
  v: 1
  type: 'question'
  /** The question, verbatim. */
  text: string
  /** The choices, when one pick answers it (one question, single choice); otherwise empty and it is answered in the session. */
  options: string[]
  /** All public questions. Missing on older cards. */
  questions?: readonly SettlementQuestion[]
  /** The owner's host confirmed this terminal result on the original message. */
  settled?: QuestionCardSettlement
  /** The person asked (the agent's owner): only their reply answers it. */
  ownerUserId: string
  /** The settlement's item id in that session. */
  questionId: string
  /**
   * The settlement's item id, on an Ask whose content stays with its owner (even when it equals `questionId`), and on
   * any card whose item has another id. A card without words says only how it ended (`allowed`, `rejected`, `answered`
   * or withdrawn).
   */
  itemId?: string
  sessionId: string
  /** The session's project on that machine (it opens the session there). */
  projectId: string
  deviceId: string
  machineLabel: string
}

/** Private pointer. The message id is the Ask item id, and the whisper recipient is its owner. */
export interface AppInstallCard {
  v: 1
  type: 'app-install'
  text: string
  agentName: string
  sessionId: string
  deviceId: string
  machineLabel: string
}

export type ComposerCard = AgentCard | ScheduleCard | QuestionCard | AppInstallCard

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

function isQuestions(value: unknown): value is SettlementQuestion[] {
  return Array.isArray(value) && value.length > 0 && value.every((question: unknown) => {
    if (!isObject(question) || !isText(question.question) || typeof question.multiSelect !== 'boolean'
      || (question.header !== undefined && typeof question.header !== 'string') || !Array.isArray(question.options)) return false
    return question.options.every((option: unknown) => isObject(option) && isText(option.optionId) && isText(option.name)
      && (option.description === undefined || typeof option.description === 'string'))
      && new Set(question.options.map((option: { optionId: string }) => option.optionId)).size === question.options.length
  })
}

/** The card in a `content_type='card'` message, or null when it is a card of some other shape. */
export function parseComposerCard(content: string | null | undefined): ComposerCard | null {
  if (!content) return null
  let card: unknown
  try { card = JSON.parse(content) } catch { return null }
  if (!isObject(card) || card.v !== 1 || !isText(card.text) || !isText(card.deviceId) || typeof card.machineLabel !== 'string') return null
  if (card.type === 'task') return parseTaskCard(card)
  if (card.type === 'schedule' && isText(card.automationId) && isText(card.scheduleLabel)) {
    return card as unknown as ScheduleCard
  }
  if (card.type === 'app-install' && isText(card.agentName) && isText(card.sessionId)) return card as unknown as AppInstallCard
  return card.type === 'question' ? parseQuestionCard(card) : null
}

function parseTaskCard(card: Record<string, unknown>): AgentCard | null {
  if (!isText(card.agentUserId) || !isText(card.agentName) || !isText(card.sessionId) || !isText(card.projectId)) return null
  // @@@legacy-shim - a card posted before files were linked in its words kept them in `files` ({itemId, name, …}): read
  // as the same lines. Expires with those cards (owner call; posted by 0.3.16 and older).
  const { files, ...rest } = card
  const legacy = Array.isArray(files) ? files.filter((file): file is { itemId: string; name: string } => isObject(file) && isText(file.itemId) && isText(file.name)) : []
  return (legacy.length ? { ...rest, text: withFileLinkLines(card.text as string, legacy) } : rest) as unknown as AgentCard
}

function parseQuestionCard(card: Record<string, unknown>): QuestionCard | null {
  if (!Array.isArray(card.options) || !card.options.every(isText) || !isText(card.ownerUserId)
    || !isText(card.questionId) || !isText(card.sessionId) || !isText(card.projectId)
    || (card.itemId !== undefined && !isText(card.itemId))) return null

  const clean = { ...card }
  if (card.questions !== undefined && !isQuestions(card.questions)) {
    delete clean.questions
  }
  const settled = card.settled
  if (settled !== undefined && (!isQuestionCardSettlement(settled)
    || (settled.state === 'answered' && isQuestions(clean.questions) && questionAnswerError(clean.questions, settled.answers)))) delete clean.settled
  return clean as unknown as QuestionCard
}

export function isQuestionCardSettlement(value: unknown): value is QuestionCardSettlement {
  if (!isObject(value) || !isText(value.at)) return false
  if (value.state === 'answered') return Boolean(parseQuestionAnswers(value.answers)?.length)
  return (value.state === 'withdrawn' || value.state === 'discuss') && value.answers === undefined
}

/**
 * `v`, `type` and `text` always lead: the cloud cuts a message to its first 100 characters for list previews and
 * notifications, and that cut of a card still reads as the person's words (`composerCardPreview`).
 */
export function serializeComposerCard(card: ComposerCard): string {
  const { v, type, text, ...rest } = card
  return JSON.stringify({ v, type, text, ...rest })
}

// Whole escapes only: a cut that lands inside one (`\`, `\u12`) ends the words just before it.
const PREVIEW_HEAD = /^\{"v":1,"type":"(task|schedule|question|app-install)","text":"((?:[^"\\]|\\u[0-9a-fA-F]{4}|\\[^u])*)/

/** A card's words from a cut-down preview of it (see `serializeComposerCard`), or null when it is not one. */
export function composerCardPreview(preview: string | null | undefined): { type: ComposerCard['type']; text: string } | null {
  const head = preview ? PREVIEW_HEAD.exec(preview) : null
  if (!head) return null
  let text: string
  try { text = JSON.parse(`"${head[2]}"`) as string } catch { return null }
  return { type: head[1] as ComposerCard['type'], text: text.replace(/[\ud800-\udbff]$/, '') }
}
