/** A file's unsaved text as kept on the file's machine, with the file's text it was typed against; `null` where that is not known. */
export type Draft = { text: string; base: string | null };

/**
 * One call about a file's draft. No call and no answer carries both of its texts: together they are twice the file, more
 * than a call to another computer or an account's answer may hold. `baseId` names the base, so the text can say what it
 * was typed against while the base travels on its own.
 *
 * - `{ text, baseId }` writes the text; `true` answers that the keeper does not hold that base. `{ text: null }` drops it.
 * - `{ baseId, base }` gives the keeper the base; `{ baseId }` reads it.
 * - Neither `text` nor `baseId` reads the text alone, or with `withBase` as a `KeptDraft`.
 */
export type DraftCall = { text?: string | null; baseId?: string; base?: string; withBase?: true };

export type KeptDraft = { text: string; baseId: string | null };

export type DraftReply = string | boolean | KeptDraft | null;

/** One file's draft as an editor reads and writes it. */
export type DraftStore = {
  get(): Promise<Draft | null>;
  put(text: string, base: string): Promise<unknown>;
  clear(): Promise<unknown>;
};

export function draftStore(call: (what: DraftCall) => Promise<unknown>): DraftStore {
  // The base last sent or read, by the name the keeper has it under: the same one is not sent again.
  let named: { base: string; id: string } | null = null;
  return {
    async get() {
      const kept = await call({ withBase: true }) as KeptDraft | string | null;
      // A computer on an older version answers with the text alone.
      if (typeof kept === 'string') return { text: kept, base: null };
      if (!kept) return null;
      const base = kept.baseId === null ? null : await call({ baseId: kept.baseId }) as string | null;
      if (base !== null && kept.baseId !== null) named = { base, id: kept.baseId };
      return { text: kept.text, base };
    },
    async put(text, base) {
      const id = named?.base === base ? named.id : crypto.randomUUID();
      named = { base, id };
      // The text goes first, at once: it is what a closing window still gets out.
      if (await call({ text, baseId: id }) === true) await call({ base, baseId: id });
    },
    clear: () => call({ text: null }),
  };
}
