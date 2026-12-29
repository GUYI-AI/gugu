/** Shared geometry of a message row and its bubble. */
export const MESSAGE_BUBBLE_LAYOUT = {
  rowPadX: { phone: 6, desktop: 14 },
  avatarGap: { phone: 0, desktop: 11 },
  /** A phone bubble leaves this much of the row free; a desktop one takes this share of it. */
  column: { phoneRest: 90, desktop: 0.70 },
  bubblePadX: { phone: 10, desktop: 12 },
} as const
