/**
 * The recent photo each picked file came from, for an agent composer's tray to tick it. Weak: a file the draft lets
 * go of is not kept for its tick. An edited image takes over its original's photo.
 */
const photoOfFile = new WeakMap<File, string>()

export const recentPhotoOf = (file: File) => photoOfFile.get(file)
export function rememberRecentPhoto(file: File, photoId: string) { photoOfFile.set(file, photoId) }
export function carryRecentPhoto(from: File, to: File) {
  const photoId = photoOfFile.get(from)
  if (photoId) photoOfFile.set(to, photoId)
}
