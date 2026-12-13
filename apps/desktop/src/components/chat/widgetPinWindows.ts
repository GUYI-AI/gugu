import { action, makeObservable, observable } from 'mobx'

/** Where a chat's floating window sits: its offsets from the conversation area's top right. */
export interface PinSpot { right: number; top: number }
export const PIN_MARGIN = 16

/**
 * One account's floating windows of pinned widgets on this device (desktop). A chat shows one: the widget its reader
 * opened from a bubble, else the newest pin. Closing (×) is the reader's own and kept, as is where a window was dragged;
 * which one is open and whether it is folded last while the app runs (back in a chat, its window is as it was left).
 */
export class WidgetPinWindows {
  readonly opened = observable.map<string, string>()
  readonly folded = observable.map<string, boolean>()
  readonly spots = observable.map<string, PinSpot>()
  readonly closed = observable.set<string>()

  constructor(private readonly key: string | null) {
    const kept = key ? readKept(key) : null
    if (kept) {
      kept.closed.forEach(id => this.closed.add(id))
      Object.entries(kept.spots).forEach(([chatId, spot]) => this.spots.set(chatId, spot))
    }
    makeObservable(this, { open: action, fold: action, close: action, place: action })
  }

  /** The widget a chat's window shows, out of its pins newest first; null: none (all closed). */
  shown(chatId: string, pins: readonly string[]): string | null {
    const opened = this.opened.get(chatId)
    if (opened && !this.closed.has(opened)) return opened
    return pins.find(id => !this.closed.has(id)) ?? null
  }

  /** From a bubble: this widget in its chat's window, unfolded, and no longer closed. */
  open(chatId: string, widgetId: string): void {
    this.opened.set(chatId, widgetId)
    this.folded.set(chatId, false)
    if (this.closed.delete(widgetId)) this.keep()
  }

  fold(chatId: string, folded: boolean): void { this.folded.set(chatId, folded) }

  close(widgetId: string): void {
    this.closed.add(widgetId)
    this.keep()
  }

  place(chatId: string, spot: PinSpot): void {
    this.spots.set(chatId, spot)
    this.keep()
  }

  private keep(): void {
    if (!this.key) return
    localStorage.setItem(this.key, JSON.stringify({ closed: [...this.closed], spots: Object.fromEntries(this.spots) }))
  }
}

function readKept(key: string): { closed: string[]; spots: Record<string, PinSpot> } | null {
  const raw = localStorage.getItem(key)
  if (!raw) return null
  const kept = JSON.parse(raw) as { closed?: unknown; spots?: unknown }
  return { closed: Array.isArray(kept.closed) ? kept.closed.filter((id): id is string => typeof id === 'string') : [],
    spots: kept.spots && typeof kept.spots === 'object' ? kept.spots as Record<string, PinSpot> : {} }
}

const windows = new Map<string, WidgetPinWindows>()
/** The signed-in account's windows (null: no account, nothing kept). */
export function widgetPinWindowsOf(userId: string | null | undefined): WidgetPinWindows {
  const id = userId ?? ''
  let found = windows.get(id)
  if (!found) windows.set(id, found = new WidgetPinWindows(userId ? `gugu.widgetPins.${userId}` : null))
  return found
}
