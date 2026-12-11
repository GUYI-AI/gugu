import { useRef, useSyncExternalStore } from 'react'
/** The shell and session page share this one-shot handoff through their existing window. */
export const TOUR_GROUP_CREATED = 'gugu:tour-group-created'
export const TOUR_TASK_CREATED = 'gugu:tour-task-created'
export const TOUR_TASK_CANCELLED = 'gugu:tour-task-cancelled'
const KEY = '__GUGU_PRODUCT_TOUR_TASK__'
const CHANGED = 'gugu:tour-task-changed'
export type ProductTourTask = {
  chatId: string
  prompt: string
  /** Registered by the real creation composer only while it owns the inserted text. */
  clearPrefill?: () => void
}
type Pending = ProductTourTask
const holder = () => window as unknown as Record<string, unknown>

export function prepareProductTourTask(task: ProductTourTask): () => void {
  const pending: Pending = task
  holder()[KEY] = pending
  window.dispatchEvent(new Event(CHANGED))
  return () => {
    pending.clearPrefill?.()
    if (holder()[KEY] === pending) { delete holder()[KEY]; window.dispatchEvent(new Event(CHANGED)) }
  }
}

/** Only this guide's intended group can read the one-shot hint, on first run or replay. */
export function readProductTourTask(chatId: string): ProductTourTask | undefined {
  const pending = holder()[KEY] as Pending | undefined
  return pending?.chatId === chatId ? pending : undefined
}

export function productTourTaskCreated(chatId: string): void {
  window.dispatchEvent(new CustomEvent(TOUR_TASK_CREATED, { detail: { chatId } }))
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
  const pending = useSyncExternalStore(subscribe, () => holder()[KEY] as Pending | undefined, () => undefined)
  const taken = useRef<ProductTourTask | undefined>(undefined)
  if (!taken.current && pending?.chatId === chatId) taken.current = readProductTourTask(chatId)
  return taken.current
}
