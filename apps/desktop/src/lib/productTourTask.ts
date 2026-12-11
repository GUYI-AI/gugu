import { createContext, useRef, useSyncExternalStore } from 'react'
import type { GroupCollabSnapshot, MessageItem } from '@gugu/core/shared/types/chat'
import { parseComposerCard, type AgentCard } from '@gugu/core/shared/ui/agentCardModels'
/** The shell and session page share this one-shot handoff through their existing window. */
export const TOUR_GROUP_CREATED = 'gugu:tour-group-created'
export const TOUR_TASK_CREATED = 'gugu:tour-task-created'
export const TOUR_AGENT_SPLIT = 'gugu:tour-agent-split'
export const TOUR_TASK_CANCELLED = 'gugu:tour-task-cancelled'
const KEY = '__GUGU_PRODUCT_TOUR_TASK__'
const CHANGED = 'gugu:tour-task-changed'
export type ProductTourTask = {
  chatId: string
  prompt: string
  /** Registered by the real creation composer only while it owns the inserted text. */
  clearPrefill?: () => void
  creation?: TourCreation
  waitingForHost?: { id: string; label: string; attempt: (TourLaunch & { projectId: string }) | false | null; retry?: () => void }
  run?: { launch: TourLaunch; result?: TourResult }
}
export type TourCreation = { installing?: string; device?: string; waiting?: 'retry' | 'confirm' | 'end'; sending?: true; failed?: true; noticeTitle?: string; retry?: () => void }

export function setProductTourCreation(task: ProductTourTask, creation: TourCreation | undefined): void {
  if (readProductTourTask(task.chatId) !== task) return
  task.creation = creation
  window.dispatchEvent(new Event(CHANGED))
}

export function useProductTourCreation(chatId: string | undefined) {
  return useSyncExternalStore(subscribe, () => chatId ? readProductTourTask(chatId)?.creation : undefined, () => undefined)
}

export type TourLaunch = { sessionId: string; cardId: string }
export type TourResult = { cardId: string; replyId?: string; agentName: string; fileName?: string; failure?: string; recharge?: true; offline?: true }
export const ProductTourCardResult = createContext<TourResult | undefined>(undefined)

export function shouldOpenGroupCreation(userId: string | undefined, members: readonly string[], roster: GroupCollabSnapshot): boolean {
  return !!userId && members.length === 1 && members[0] === userId
    && roster.humans.length === 1 && roster.humans[0]?.id === userId && roster.agents.length === 0
}

export function tourSourceCard(chatId: string, launch: TourLaunch, messages: readonly MessageItem[]): AgentCard | undefined {
  const row = messages.find((msg) => msg.chat_id === chatId && msg.id === launch.cardId && msg.is_mine && msg.content_type === 'card' && !msg.retracted_at)
  const card = row && parseComposerCard(row.content)
  if (card?.type === 'task' && card.sessionId === launch.sessionId) return card
}

export function findTourReply(chatId: string, cardId: string, agentId: string, messages: readonly MessageItem[]) {
  return messages.find((msg) => msg.chat_id === chatId && msg.sender_user_id === agentId && msg.reply_to_message_id === cardId && !msg.retracted_at
    && (msg.content_type === 'text' || msg.content_type === 'attachment'))
}

const holder = () => window as unknown as Record<string, unknown>

export function prepareProductTourTask(task: ProductTourTask): () => void {
  holder()[KEY] = task
  window.dispatchEvent(new Event(CHANGED))
  return () => {
    task.clearPrefill?.()
    if (holder()[KEY] === task) { delete holder()[KEY]; window.dispatchEvent(new Event(CHANGED)) }
  }
}

/** Only this guide's intended group can read the one-shot hint, on first run or replay. */
export function readProductTourTask(chatId: string): ProductTourTask | undefined {
  const pending = holder()[KEY] as ProductTourTask | undefined
  return pending?.chatId === chatId ? pending : undefined
}

export function productTourTaskCreated(chatId: string, launch?: TourLaunch): void {
  const task = readProductTourTask(chatId)
  if (task && launch) { task.run = { launch }; window.dispatchEvent(new Event(CHANGED)) }
  window.dispatchEvent(new CustomEvent(TOUR_TASK_CREATED, { detail: { chatId, launch } }))
}

export function publishProductTourResult(chatId: string, launch: TourLaunch, result: TourResult): void {
  const task = readProductTourTask(chatId)
  if (task?.run?.launch !== launch) return
  const prior = task.run.result
  if (prior?.replyId === result.replyId && prior?.offline === result.offline && prior?.failure === result.failure && prior?.agentName === result.agentName && prior?.fileName === result.fileName) return
  task.run = { launch, result }
  window.dispatchEvent(new Event(CHANGED))
}

export function productTourTaskCancelled(chatId: string): void {
  window.dispatchEvent(new CustomEvent(TOUR_TASK_CANCELLED, { detail: { chatId } }))
}

function subscribe(listener: () => void) {
  window.addEventListener(CHANGED, listener)
  return () => window.removeEventListener(CHANGED, listener)
}

/** A real box already open when Help replays the guide receives the same empty-draft rule. */
export function useProductTourTask(chatId: string): ProductTourTask | undefined {
  const pending = useSyncExternalStore(subscribe, () => holder()[KEY] as ProductTourTask | undefined, () => undefined)
  const taken = useRef<ProductTourTask | undefined>(undefined)
  if (!taken.current && !pending?.run && pending?.chatId === chatId) taken.current = readProductTourTask(chatId)
  return taken.current
}

export function useProductTourRun(chatId: string | null | undefined) {
  return useSyncExternalStore(subscribe, () => chatId ? readProductTourTask(chatId)?.run : undefined, () => undefined)
}
