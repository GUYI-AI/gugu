// gugu-dev#1708 Every old route to the retired personal assistant (a saved layout of its session, a link, an old settings
// section, a notification row) opens its chat as any chat. Reads only the shell's published identity (lib/shellIdentity.ts),
// so the session page can use it without the account reading (lib/retiredAssistant.ts).
import { appState } from '../session/renderer/lib/stores/app-state'
import { openLinkTarget } from './guguLinks'
import { readShellIdentityBridge } from './shellIdentity'
import { platform } from '../platform'
import { UI_EVENTS } from './uiEvents'

/** Its chat now, if the shell has recognised it. */
export function retiredAssistantChatId(): string | null {
  const shell = readShellIdentityBridge()?.getSnapshot()
  return shell?.retiredAssistantState === 'found' ? shell.retiredAssistantChatId : null
}

/** Every old route to it (a saved layout of its session, a link, an old settings section): its chat, as any chat. */
export function openRetiredAssistantChat(): boolean {
  const chatId = retiredAssistantChatId()
  if (chatId) void openLinkTarget({ kind: 'chat', chatId }).catch(() => undefined)
  return !!chatId
}

/**
 * Old links to Settings' 咕咕 group (its profile, its connected apps): its chat when there is one; with none, connected
 * apps are the person's installed connectors and the profile goes nowhere. Answers whether it went anywhere.
 */
export function openRetiredAssistantPage(page: 'settings' | 'connected-apps'): boolean {
  if (openRetiredAssistantChat()) return true
  const shell = readShellIdentityBridge()?.getSnapshot()
  if (!shell?.ownerId || shell.retiredAssistantState !== 'none' || page !== 'connected-apps' || !platform.capabilities.sessionHost) return false
  window.dispatchEvent(new Event(UI_EVENTS.closeSettings))
  window.dispatchEvent(new Event(UI_EVENTS.sessionpageReveal))
  appState.navigation.navigate('apps', { location: { tab: 'connectors', installed: { direct: true } } })
  return true
}
