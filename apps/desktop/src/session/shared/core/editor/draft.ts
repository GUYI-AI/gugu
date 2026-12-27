/** A file's unsaved text as kept on the file's machine, with the file's text it was typed against; `null` where that is not known. */
export type Draft = { text: string; base: string | null };

/** One call about a file's draft: no `text` reads it (`withBase`: as a `Draft`, else the text alone), `null` drops it. */
export type DraftCall = { text?: string | null; base?: string; withBase?: true };
