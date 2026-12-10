/** Product configuration for the input composer menu bar (输入框菜单栏). */
const PHONE_COMPOSER_MENU_BAR = {
  direct: [],
  attachmentOnly: ['attachments'],
  room: ['topics', 'agents'],
  agent: ['work', 'skills', 'agents'],
  roomAgent: ['work', 'skills', 'topics', 'agents'],
  // A new Agent, in a group or not: its folder (which says the computer) then its agent and model, the desktop's row.
  create: ['folder', 'work'],
} as const

type PhoneMenuSurface = keyof typeof PHONE_COMPOSER_MENU_BAR
type PhoneMenuItem = (typeof PHONE_COMPOSER_MENU_BAR)[PhoneMenuSurface][number]

export function phoneMenuBar(surface: PhoneMenuSurface, available: Partial<Record<PhoneMenuItem, boolean>>) {
  return PHONE_COMPOSER_MENU_BAR[surface].filter(item => available[item] === true)
}
