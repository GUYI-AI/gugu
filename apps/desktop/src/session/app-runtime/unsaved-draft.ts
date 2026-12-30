// @@@unsaved-draft — what was typed into a file and not saved, kept on the file's machine for after a quit or a crash. One
// logic for every editor that works a file whole: the Files App's (preinstalled-apps/workspace/source-file.js, which gets it
// with the editor kit) and the changes view's (renderer/lib/text-model/model-registry.ts). An editor only says that its
// text or the file changed. When to write, in what order, when to drop and how kept text comes back are decided here.
//
// One file has one draft, whichever editor wrote it. Two editors open on it do not share what is typed: the draft is what
// was written last (typed, or written again after the file changed under it), and a save or a discard in one drops only
// what that one itself put there or took from there.
import type { Draft, DraftStore } from '@shared/core/editor/draft';
import { mergeThreeWay } from './apply-from';

/** How long after a change the draft is written, whatever is typed meanwhile: what a quit can lose. */
export const DRAFT_KEEP_MS = 500;

const lines = (text: string) => text.replace(/\r\n?/g, '\n');

/**
 * @param state the editor's unsaved text and the file it stands on; `null` when nothing is unsaved; `undefined` when the
 *   editor no longer holds the file, so the draft is left as it is.
 */
export function unsavedDraft({ store, state, onError }: {
  store: DraftStore;
  state(): { text: string; base: string } | null | undefined;
  onError(error: unknown): void;
}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let writing: Promise<void> | null = null;
  let again = false;
  /** The text this editor last put there or took from there. */
  let mine: { text: string; base: string | null } | null = null;
  /** The text of a write that did not come back whole: it may be there all the same. These two are all it drops. */
  let unanswered: string | null = null;
  /** The draft could not be read when the editor opened: there may be one this editor never saw. */
  let unread = false;

  async function write(): Promise<void> {
    const now = state();
    if (now === undefined) return;
    if (now === null) {
      if (!mine && unanswered === null) return;
      const kept = await store.get();
      if (kept && (lines(kept.text) === mine?.text || lines(kept.text) === unanswered)) await store.clear();
      mine = unanswered = null;
      return;
    }
    const next = { text: lines(now.text), base: lines(now.base) };
    if (mine?.text === next.text && mine.base === next.base) return;
    // One never seen is not written over: it stays, and comes back when the file is next opened.
    if (unread && await store.get()) return;
    unread = false;
    unanswered = next.text;
    await store.put(next.text, next.base);
    mine = next;
    unanswered = null;
  }

  /** One write on its way at a time; a change meanwhile is written after it. */
  function run(): Promise<void> {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (writing) {
      again = true;
      return writing;
    }
    writing = (async () => {
      try {
        do {
          again = false;
          await write();
        } while (again);
      } finally {
        writing = null;
      }
    })().catch(onError);
    return writing;
  }

  /** Writes now what is waiting. */
  const flush = () => (timer !== null || writing ? run() : Promise.resolve());
  const leaving = () => void flush();
  globalThis.addEventListener?.('pagehide', leaving);

  return {
    /**
     * The text an editor starts with, the file saying `disk`: the draft, with what changed in the file since it was typed
     * merged in; `disk` when there is none. A draft whose base is not known comes back as it is.
     */
    async restore(disk: string): Promise<string> {
      // Not reachable is no draft to put back: the file still opens, however the read failed.
      let kept: Draft | null = null;
      try {
        kept = await store.get();
      } catch (error) {
        unread = true;
        onError(error);
      }
      if (!kept) return lines(disk);
      mine = { text: lines(kept.text), base: kept.base === null ? null : lines(kept.base) };
      // The same text on both sides is one change, not two for the merge to keep.
      const text = mine.base === null || mine.text === lines(disk) ? mine.text : mergeThreeWay(mine.base, mine.text, lines(disk));
      // The file says the same by now: nothing is unsaved.
      if (text === lines(disk)) {
        mine = null;
        await store.clear().catch(onError);
      }
      return text;
    },
    /** The editor's text or the file changed, by typing, a save, a discard or a change from outside. */
    changed() {
      timer ??= setTimeout(() => void run(), DRAFT_KEEP_MS);
    },
    flush,
    /** The editor is gone for good. */
    dispose() {
      globalThis.removeEventListener?.('pagehide', leaving);
      return flush();
    },
  };
}
