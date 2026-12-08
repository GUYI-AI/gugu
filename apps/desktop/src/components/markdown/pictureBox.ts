import type { CSSProperties } from 'react'
import type { GroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { knownPictureSize } from '../../lib/files/pictureSizes'
import { inlineImageStyle } from '../chat/inlineImageBox'

/** Which picture a size is remembered under (pictureSizes.ts): a group file; a web address. */
export const filePictureKey = (link: GroupFileLink) => `file:${link.itemId}`
export const webPictureKey = (url: string) => `web:${url}`

/**
 * A folder file's picture size, for every reader of words that link it (a session's transcript, markdown pictures): its
 * record's width and height, read as the words arrived (`readLinkedPictureSizes`) or when it was drawn, or this device's
 * own measure of it (a picture it sent, `holdTurnFile`). Undefined: drawn in the waiting box.
 */
export function folderPictureSize(itemId: string): { width: number; height: number } | undefined {
  return knownPictureSize(filePictureKey({ itemId }))
}

/**
 * A picture's box, decided once when it mounts (and by its placeholder while its code loads, the same answer): its size as
 * this device last decoded it, fitted as an attached picture is; else undefined, the waiting box (`.gg-md-picture--waiting`).
 */
export function pictureBox(key: string): CSSProperties | undefined {
  return inlineImageStyle(knownPictureSize(key))
}
