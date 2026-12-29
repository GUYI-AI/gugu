/** Why now is a bad moment to ask, or null. Everything is read from what the app already keeps or shows. */
import { readEntries } from '../notification-center'
import { lastTroubleNoticeAt, persistentNotices } from '../notices'
import { AUTOMATION_TEST_IDS } from '../platform/automationDom'

const TROUBLE_MEMORY_MS = 24 * 60 * 60 * 1000
const OVERLAYS = '[data-layer-open], [data-product-tour-active], [role="dialog"], [role="alertdialog"], .pswp'
const CALL = '[data-window-voice-call], [data-voice-call-avatar]'
// @@@two-composers - a chat's composer, and the one of an agent's own chat (the session prompt editor).
const COMPOSERS = `[data-testid="${AUTOMATION_TEST_IDS.chatComposer}"], [data-testid="prompt-editor"]`

export function busyReason(now: number): string | null {
  if (!navigator.onLine) return 'offline'
  if (document.visibilityState !== 'visible' || !document.hasFocus()) return 'the window is in the background'
  if (troubleSince(now - TROUBLE_MEMORY_MS)) return 'something failed in the last day'
  if (persistentNotices.read().some((notice) => !notice.deferred && !notice.shownInline)) return 'another card is waiting'
  if (onScreen(OVERLAYS).length > 0) return 'a dialog, menu, viewer or guide is up'
  if (onScreen(CALL).length > 0) return 'on a call'
  if (typing()) return 'typing'
  return null
}

/** A failure or a warning said on screen in this run, or one the bell holds: an agent's, an unsent message's. */
function troubleSince(since: number): boolean {
  return lastTroubleNoticeAt() > since || readEntries().some((entry) =>
    entry.at > since && (entry.tone === 'error' || entry.tier === 'error' || entry.tier === 'warning'))
}

function onScreen(selector: string): Element[] {
  return [...document.querySelectorAll(selector)].filter((element) => element.checkVisibility?.() ?? true)
}

/** Words under the caret, or a draft waiting in a chat's composer. */
function typing(): boolean {
  const focused = document.activeElement
  const drafts = onScreen(COMPOSERS)
  if (focused?.matches('input, textarea, [contenteditable="true"]')) drafts.push(focused)
  return drafts.some((element) => {
    const words = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : element.textContent
    return Boolean(words?.trim())
  })
}
