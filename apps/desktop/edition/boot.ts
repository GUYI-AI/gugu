/** A startup picture an edition keeps on this device. */
export interface StartupPicture {
  /** It plays on its own: with motion turned down it is left unread and the still first frame stays. */
  moves: boolean
  /** The file itself, an image or a video by its type; null = it is not here. */
  read(): Promise<Blob | null>
}

/** The edition's startup picture, asked for before React; null = the app's dot letters. It must not throw. */
export function startupPicture(): StartupPicture | null {
  return null
}
