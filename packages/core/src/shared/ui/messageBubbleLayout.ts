/** Shared geometry of a message row and its bubble; App checks use the same phone slot as the chat. */
export const MESSAGE_BUBBLE_LAYOUT = {
  rowPadX: { phone: 6, desktop: 14 },
  avatarGap: { phone: 0, desktop: 11 },
  /** A phone bubble leaves this much of the row free; a desktop one takes this share of it. */
  column: { phoneRest: 90, desktop: 0.70 },
  bubblePadX: { phone: 10, desktop: 12 },
} as const

export const PHONE_VIEWPORT_WIDTH = 412

/** The check models this phone viewport; CDP rounds its fractional iframe width down to an integer. */
export function phoneWidgetWidth(): number {
  const layout = MESSAGE_BUBBLE_LAYOUT
  const row = PHONE_VIEWPORT_WIDTH - 2 * layout.rowPadX.phone
  const column = row - layout.column.phoneRest
  return Math.min(420, column - 2 * layout.bubblePadX.phone)
}
