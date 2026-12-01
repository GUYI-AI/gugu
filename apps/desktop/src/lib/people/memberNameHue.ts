import { BODY_COLORS, avatarColorIndex } from '@gugu/core/shared/ui/avatarPalette.mjs'

/** A member's name takes the identity hue of its stable id (the hue its generated default face is drawn in); no id, the first. */
export function memberNameHue(id: string | null | undefined): number {
  return BODY_COLORS[id?.trim() ? avatarColorIndex(id) : 0].hue
}
