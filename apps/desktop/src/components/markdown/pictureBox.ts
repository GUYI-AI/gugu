import type { CSSProperties } from 'react'
import type { GroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { fileImageLinks } from '@gugu/session-core/acp/inline-file-images'
import { readFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import { knownPictureSize, rememberPictureSize } from '../../lib/files/pictureSizes'
import { rendererLogger } from '../../lib/log'
import { validSize } from '../chat/originalSize'
import { inlineImageStyle } from '../chat/inlineImageBox'

/** Which picture a size is remembered under (pictureSizes.ts): a group file; a web address. */
export const filePictureKey = (link: GroupFileLink) => `file:${link.itemId}`
export const webPictureKey = (url: string) => `web:${url}`

/**
 * A folder file's picture size as this device knows it: its own measure (a picture it sent, `holdTurnFile`) or its record's,
 * read the last time it was drawn here. A session's transcript reads the size its host sent with the words first
 * (`STORED_PICTURE_SIZES`) and this only when they came without one (an older host). Undefined: drawn in the waiting box,
 * and its record is read for the next draw, never waited on.
 */
export function folderPictureSize(itemId: string): { width: number; height: number } | undefined {
  const key = filePictureKey({ itemId })
  const known = knownPictureSize(key)
  if (!known) {
    void import('../../lib/fileAccess').then(access => access.fileMetadata(itemId)).then(file => {
      const size = validSize(file.status === 'ready' ? file.revision : file.status === 'pending' ? file : undefined)
      if (size) rememberPictureSize(key, size)
    }).catch((error: unknown) => rendererLogger('chat/folder-file-size').warn({ itemId, error }, 'Could not read linked picture dimensions'))
  }
  return known
}

/** The known sizes of the folder pictures the words link, by item id (`PromptInput.pictureSizes`); undefined: none. */
export function linkedPictureSizes(text: string): Record<string, { width: number; height: number }> | undefined {
  const linked = readFileLinkLines(text)
  const sizes = [...fileImageLinks(linked.text).map(link => link.itemId), ...linked.files.map(file => file.itemId)]
    .flatMap(itemId => { const size = knownPictureSize(filePictureKey({ itemId })); return size ? [[itemId, size] as const] : [] })
  return sizes.length ? Object.fromEntries(sizes) : undefined
}

/**
 * A picture's box, decided once when it mounts (and by its placeholder while its code loads, the same answer): its size as
 * this device last decoded it, fitted as an attached picture is; else undefined, the waiting box (`.gg-md-picture--waiting`).
 */
export function pictureBox(key: string): CSSProperties | undefined {
  return inlineImageStyle(knownPictureSize(key))
}
