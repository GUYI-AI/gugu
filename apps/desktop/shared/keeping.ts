import type { FileActor, FileRef } from '@gugu/core/shared/fileResolver'

declare const leave: unique symbol
/**
 * @@@keeping - Leave to put a file outside gugu: saved on the device, opened in another app, shared out. Every function
 * that does one takes it, and only `keepFile` (the window) and `keepInWindow` (main) give it, after asking the team's
 * restriction, so a new way out cannot skip either the question or the record. The few places that assert one say why.
 */
export type Keeping = { readonly [leave]: true }

/** A chat file a copy is made of. A way out names them; `[]` says what it writes is none (a CSV, a poster, a session's file). */
export type ChatFile = { ref: FileRef; name: string; actor?: FileActor }
