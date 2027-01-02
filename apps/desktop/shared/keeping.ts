import type { FileActor, FileRef } from '@gugu/core/shared/fileResolver'

declare const leave: unique symbol
/**
 * @@@keeping - Leave to put a file outside gugu: saved on the device, opened in another app, shared out. Every function
 * that does one takes it, and only `keepFile` (the window) and `keepInWindow` (main) give it, after asking the team's
 * restriction, so a new way out cannot skip either the question or the record. The few places that assert one say why.
 */
export type Keeping = {
  readonly [leave]: true
  /** The window's, called as the file is handed to the system, its bytes read by then: throws if its reader has left. */
  readonly handingOver?: () => void
}

/**
 * A file on its way out: its name is what the team's check looks at, and one with a `ref` is a chat file, recorded after.
 * `[]` says the bytes are the product's own (a CSV, a poster): only the restriction is asked.
 * @@@kept-by - A chat file names who read it, taken where the read starts: a save can end after another account signed in
 * here, and the one way out never asks who is here to fill it in. Another one here as it is asked: refused.
 */
export type KeptFile = { name: string } & ({ ref: FileRef; actor: FileActor } | { ref?: undefined; actor?: undefined })
