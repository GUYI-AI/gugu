import type { SessionpageOpenedFileChunk } from '@gugu/session-core/session-record/contract'

/**
 * An owner-notification file stays on the session's machine, in the session's folder (which need not be under home). A
 * task timeline reads it the way it reads any file its session handed to people: that machine's session file read,
 * which admits the files the session's own records name. While a timeline is drawn it lends that reader here, under its
 * session; nothing else reads these files.
 */
export type SessionFileReader = {
  whole: (path: string) => Promise<Blob>
  /** Part of the file: at most one of the read's chunks, short only at the file's end. */
  chunk: (path: string, offset: number, length: number) => Promise<SessionpageOpenedFileChunk>
}

const readers = new Map<string, SessionFileReader>()

export function lendSessionFileReader(sessionId: string, reader: SessionFileReader): () => void {
  readers.set(sessionId, reader)
  return () => { if (readers.get(sessionId) === reader) readers.delete(sessionId) }
}

export const sessionFileReader = (sessionId: string | null) => (sessionId ? readers.get(sessionId) : undefined)
