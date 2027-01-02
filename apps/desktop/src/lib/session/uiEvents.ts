import { UI_EVENTS } from '../../../shared/ui-events'

export { UI_EVENTS }

export function requestGroupAgentCreation(chatId: string): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.createAgentInGroup, { detail: { chatId } }))
}

/** The one member picker over the group; with `topicId`, it invites into that topic of the group. */
export function openGroupMemberPicker(chatId: string, topicId?: string): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.addGroupMembers, { detail: { chatId, topicId } }))
}

/** The settings of one of my bots, over whatever is on screen. */
export function openMyBot(botId: string): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.openMyBot, { detail: { botId } }))
}

export function openFriendRequest(detail: { id: string; name: string; avatarUrl?: string | null; currentUserId: string }): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.requestFriend, { detail }))
}

/** The workspace and the shell are separate renderer roots in the same window. */
export function revealWorkspace(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(UI_EVENTS.revealWorkspace))
}
