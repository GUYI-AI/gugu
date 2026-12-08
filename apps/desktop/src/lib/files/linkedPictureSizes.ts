import type { FileMetadata } from '@gugu/core/shared/fileResolver'
import { validSize } from '@/components/chat/originalSize'
import { filePictureKey } from '@/components/markdown/pictureBox'
import { rendererLogger } from '../log'
import { knownPictureSize, rememberPictureSize } from './pictureSizes'

const FILE_ID = /gugu-file:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi
/** A record that does not come in this long leaves its pictures in the waiting box; what follows it is not held up longer. */
const RECORD_WAIT_MS = 3_000
/** Read once per run: a file with no size (not a picture, gone) is not asked for again with every page that links it. */
const asked = new Set<string>()
const log = rendererLogger('files/linked-picture-sizes')

/**
 * @@@picture-sizes-on-arrival - A picture a session's words link is drawn at the size its folder file's record holds (the
 * width and height written when the file was placed, the field a chat's file_metadata carries). The records of the pictures
 * this device does not know yet are read as the words arrive, in one batch (the metadata loader joins the reads of one
 * moment), and remembered (pictureSizes) before the words are drawn: every reader's first frame has the size. Answers null
 * when there is nothing to read; a record that cannot be read leaves its picture without a size, as before.
 */
export function readLinkedPictureSizes(value: unknown, read: (itemId: string) => Promise<FileMetadata>): Promise<void> | null {
  const ids = new Set<string>()
  for (const [, id] of (JSON.stringify(value) ?? '').matchAll(FILE_ID)) {
    const itemId = id!.toLowerCase()
    if (!asked.has(itemId) && !knownPictureSize(filePictureKey({ itemId }))) ids.add(itemId)
  }
  if (!ids.size) return null
  const reads = [...ids].map(itemId => {
    asked.add(itemId)
    return read(itemId).then(file => {
      const size = validSize(file.status === 'ready' ? file.revision : file.status === 'pending' ? file : undefined)
      if (size) rememberPictureSize(filePictureKey({ itemId }), size)
    }, (error: unknown) => log.warn({ itemId, error }, 'Could not read a linked picture\'s record'))
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<void>(resolve => { timer = setTimeout(() => { log.warn({ count: ids.size }, 'Linked picture records are late; drawing without them'); resolve() }, RECORD_WAIT_MS) })
  return Promise.race([Promise.all(reads).then(() => undefined), late]).finally(() => clearTimeout(timer))
}

/** Tests: a new run. */
export function resetLinkedPictureSizesForTest(): void {
  asked.clear()
}
