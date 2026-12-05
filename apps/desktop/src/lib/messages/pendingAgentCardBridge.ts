import { useMemo, useSyncExternalStore } from 'react'

/**
 * @@@pending-agent-card - a group's new-agent card from the moment it is sent, before the host has written it.
 * The card is the creating session's first message (`initialMessageId`, the id the host writes it with); the session page
 * publishes it here when its optimistic session is made and takes it back if creating fails. The chat draws it as a
 * pending row of that id, which the host's row takes over (same id, same React key) — nobody but the host writes it.
 * Births are when this device sent a card (or made its session): the card's own motion plays from that instant, once.
 */
export type PendingAgentCard = { id: string; chatId: string; sessionId: string; text: string; createdAt: string; agentType?: string }

type State = { cards: readonly PendingAgentCard[]; births: Record<string, number> }
const KEY = '__GUGU_PENDING_AGENT_CARDS__'
const EVENT = 'gugu:pending-agent-cards'
const EMPTY: readonly PendingAgentCard[] = []
const state = (): State => {
  const slot = window as unknown as Record<string, State | undefined>
  return slot[KEY] ??= { cards: EMPTY, births: {} }
}
const publish = (next: Partial<State>) => {
  const current = state()
  ;(window as unknown as Record<string, State>)[KEY] = { ...current, ...next }
  window.dispatchEvent(new Event(EVENT))
}

/** The card is on its way: drawn in its chat now; its card and its session are born now. */
export function addPendingAgentCard(card: PendingAgentCard): void {
  const now = Date.now()
  publish({ cards: [...state().cards.filter((c) => c.id !== card.id), card], births: { ...state().births, [card.id]: now, [card.sessionId]: now } })
}

/** Creating failed, or the host's row is here: the pending card goes. */
export function removePendingAgentCard(id: string): void {
  if (state().cards.some((c) => c.id === id)) publish({ cards: state().cards.filter((c) => c.id !== id) })
}

/** When this device gave birth to this card or session (epoch ms), or null: only those play their arrival. */
export function agentCardBirth(id: string | null | undefined): number | null {
  return id ? state().births[id] ?? null : null
}

const subscribe = (listener: () => void) => {
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}

/** The chat's pending cards. */
export function usePendingAgentCards(chatId: string | null | undefined): readonly PendingAgentCard[] {
  const cards = useSyncExternalStore(subscribe, () => state().cards)
  return useMemo(() => {
    const mine = chatId ? cards.filter((c) => c.chatId === chatId) : EMPTY
    return mine.length ? mine : EMPTY
  }, [cards, chatId])
}

const LAUNCH = 'gugu:agent-card-launch'

/** Send was pressed on a chat's Create Agent page: said before the page's draft is taken (it still shows what was sent). */
export function announceAgentCardLaunch(chatId: string): void {
  window.dispatchEvent(new CustomEvent<string>(LAUNCH, { detail: chatId }))
}

/** Hear a chat's launches, synchronously, while its page still shows what was sent. */
export function onAgentCardLaunch(chatId: string, listener: () => void): () => void {
  const hear = (event: Event) => { if ((event as CustomEvent<string>).detail === chatId) listener() }
  window.addEventListener(LAUNCH, hear)
  return () => window.removeEventListener(LAUNCH, hear)
}
