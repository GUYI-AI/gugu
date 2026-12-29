import { fileMetadata as readFileMetadata } from '../fileAccess'
import { replica } from '../replica'
import { THUMB_GC_MS } from '../sentFileCopies'

/** A chat file's metadata as the resolver answers this reader; flows that must ask afresh (lib/fileHost.ts) call the resolver directly. */
export const chatFileMetadata = replica({
  name: 'fileMetadata',
  scope: 'account',
  toldBy: 'log',
  // As long as a thumbnail is kept: a picture in a message's words has no row metadata, so it is drawn from this.
  keep: THUMB_GC_MS,
  read: (_accountId: string, itemId: string) => readFileMetadata(itemId),
})
