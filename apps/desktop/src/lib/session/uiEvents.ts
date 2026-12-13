import { UI_EVENTS } from '../../../shared/ui-events'

export { UI_EVENTS }

export function requestGroupAgentCreation(chatId: string): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.createAgentInGroup, { detail: { chatId } }))
}

export function openGroupMemberPicker(chatId: string): void {
  window.dispatchEvent(new CustomEvent(UI_EVENTS.addGroupMembers, { detail: { chatId } }))
}
