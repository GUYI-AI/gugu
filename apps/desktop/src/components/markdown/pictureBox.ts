import type { CSSProperties } from 'react'
import type { GroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { knownPictureSize } from '../../lib/files/pictureSizes'
import { inlineImageStyle } from '../chat/inlineImageBox'

/** Which picture a size is remembered under (pictureSizes.ts): a group file's version, or the file as it is now; a web address. */
export const filePictureKey = (link: GroupFileLink) => `file:${link.itemId}@${link.version ?? 'now'}`
export const webPictureKey = (url: string) => `web:${url}`

/**
 * A picture's box, decided once when it mounts (and by its placeholder while its code loads, the same answer): its size as
 * this device last decoded it, fitted as an attached picture is; else undefined, the waiting box (`.gg-md-picture--waiting`).
 */
export function pictureBox(key: string): CSSProperties | undefined {
  return inlineImageStyle(knownPictureSize(key))
}
