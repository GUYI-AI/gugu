import { UI_EVENTS } from '../../../shared/ui-events'

export { UI_EVENTS }

export function requestGroupAgentCreation(chatId: string): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.createAgentInGroup, { detail: { chatId } }))
}

export function openGroupMemberPicker(chatId: string): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.addGroupMembers, { detail: { chatId } }))
}

export function openFriendRequest(detail: { id: string; name: string; avatarUrl?: string | null; currentUserId: string }): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.requestFriend, { detail }))
}
