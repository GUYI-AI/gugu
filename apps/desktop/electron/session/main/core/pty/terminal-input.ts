import type { Pty } from './pty';

/**
 * The one way input reaches an agent PTY: what a person types (`writeTerminalInput`) and what the host types for
 * a chat message (`writeWhenNoDraft`). Both run on one queue per PTY, and this file alone decides whether the person
 * has a line they have not submitted yet.
 *
 * Two rules live here:
 *
 * 1. A submit stays a separate event in the byte stream (#4525), on both sides. When a submit key and the bytes
 *    next to it arrive together, a harness can read them at once and settle the wrong composer: text right before
 *    it is lost (Codex 0.147), and text right after it joins the line it submits (OpenCode 1.18: a person's Enter
 *    and a chat message 1 ms later became one queued prompt). So a submit key waits until it is the harness's
 *    declared separation after the previous write, and the next write waits as long after the submit key. Other
 *    text goes out at once; harnesses that declare nothing pay nothing.
 *
 * 2. A chat message is never typed into the person's unfinished line. The composer is shared: typed into a draft,
 *    the message and the draft become one line, and the person's own Enter then submits an empty one. So a message
 *    waits while the person has a draft and goes in once that line ends. There is deliberately no deadline: a draft
 *    still there means the composer is in use, and writing anyway after a timeout is this same bug again.
 *
 *    The draft is read from the bytes the person sends, nothing else, and kept as the text itself:
 *    - Printable text (bracketed-paste content included) and newlines typed into it are appended.
 *    - Backspace at the end of the text removes the last character when that is certain: a grapheme of one code
 *      point. Deleting part of a cluster (an emoji sequence, a letter with combining marks) is not certain.
 *    - Enter, Ctrl-C and a lone Esc end the line. Ctrl-U ends it too while the cursor is known to be at its end.
 *    - The terminal's own reports (cursor position, modes, device attributes, colours — e.g. its answers to the
 *      queries a TUI makes at startup), focus reports and mouse reports (OpenCode turns mouse reporting on) are not
 *      typing.
 *    - Anything else — cursor and history keys, Delete, Ctrl-W, Alt+key, Tab, other control keys — leaves the
 *      text unknown. An unknown line counts as a draft until it ends for certain (Enter, Ctrl-C, Esc).
 *    So every mistake leans towards "there is a draft": the message then waits until the person ends the line.
 *    It never writes into text that is still there. The cost: on a harness without mouse reporting where the
 *    terminal turns the wheel into arrow keys, scrolling also leaves the line unknown until it ends.
 */

const SUBMIT_KEY = '\r';
const ESC = '\x1b';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

type InputState = {
  lastWriteAt: number;
  lastSubmitAt: number;
  queue: Promise<void>;
  /** What the person has typed since their line last ended, while that is known exactly. */
  draft: string;
  /** The person did something to the line whose effect is not known (rule 2): it counts as a draft. */
  unsure: boolean;
  inPaste: boolean;
  exited: boolean;
  /** Messages waiting for the draft to end (or the PTY to exit). */
  waiters: Set<() => void>;
};

const inputStates = new WeakMap<Pty, InputState>();

function stateFor(pty: Pty): InputState {
  const existing = inputStates.get(pty);
  if (existing) return existing;
  const created: InputState = {
    lastWriteAt: 0,
    lastSubmitAt: 0,
    queue: Promise.resolve(),
    draft: '',
    unsure: false,
    inPaste: false,
    exited: false,
    waiters: new Set(),
  };
  inputStates.set(pty, created);
  pty.onExit(() => {
    // Whatever waits on this PTY hears it is gone; anything after that starts from a clean state.
    if (inputStates.get(pty) === created) inputStates.delete(pty);
    created.exited = true;
    wake(created);
  });
  return created;
}

function wake(state: InputState): void {
  for (const waiter of state.waiters) waiter();
  state.waiters.clear();
}

type Clock = { now: () => number; delay: (ms: number) => Promise<void> };

const realClock: Clock = {
  now: () => Date.now(),
  delay: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/** Rule 1: hold `data` back until it is `separationMs` clear of the submit key next to it. */
async function keepSubmitApart(state: InputState, data: string, separationMs: number, clock: Clock): Promise<void> {
  if (separationMs <= 0) return;
  const since = data === SUBMIT_KEY ? state.lastWriteAt : state.lastSubmitAt;
  const elapsed = clock.now() - since;
  if (elapsed < separationMs) await clock.delay(separationMs - elapsed);
}

function wrote(state: InputState, data: string, clock: Clock): void {
  state.lastWriteAt = clock.now();
  if (data.includes(SUBMIT_KEY)) state.lastSubmitAt = state.lastWriteAt;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function hasDraft(state: InputState): boolean {
  return state.unsure || state.draft.length > 0;
}

function endLine(state: InputState): void {
  state.draft = '';
  state.unsure = false;
}

function backspace(state: InputState): void {
  if (state.unsure || state.draft === '') return;
  let last = '';
  for (const { segment } of graphemes.segment(state.draft)) last = segment;
  if ([...last].length === 1) state.draft = state.draft.slice(0, -last.length);
  else state.unsure = true;
}

/** Reports the terminal sends by itself, and focus / mouse reports: none of them edits the line. */
function isReport(params: string, final: string): boolean {
  return final === 'R' || final === 'c' || final === 'y' || final === 'n'      // position, attributes, modes, status
    || ((final === 'I' || final === 'O') && params === '')                  // focus in / out
    || ((final === 'M' || final === 'm') && params.startsWith('<'));         // SGR mouse
}

/** Follow the person's line through one write of theirs (see rule 2). */
function trackDraft(state: InputState, data: string): void {
  let i = 0;
  while (i < data.length) {
    if (state.inPaste) {
      const end = data.indexOf(PASTE_END, i);
      state.draft += data.slice(i, end === -1 ? data.length : end);
      if (end === -1) break;
      state.inPaste = false;
      i = end + PASTE_END.length;
      continue;
    }
    if (data.startsWith(PASTE_START, i)) {
      state.inPaste = true;
      i += PASTE_START.length;
      continue;
    }
    const char = String.fromCodePoint(data.codePointAt(i)!);
    if (char === ESC) {
      const next = data[i + 1];
      if (next === undefined) {
        endLine(state);                                   // a lone Esc
        i += 1;
      } else if (next === '[') {                          // CSI: parameters, then one final byte @..~
        let end = i + 2;
        while (end < data.length && !/[@-~]/.test(data[end])) end += 1;
        if (!isReport(data.slice(i + 2, end), data[end] ?? '')) state.unsure = true;
        i = end + 1;
      } else if (next === ']' || next === 'P' || next === '_' || next === '^') {
        // OSC / DCS / APC / PM: a string up to BEL or ST, e.g. the terminal's colour reports (`ESC ] 10 ; rgb:… ESC \`).
        const bel = data.indexOf('\x07', i + 2);
        const st = data.indexOf(`${ESC}\\`, i + 2);
        i = Math.min(data.length, bel === -1 ? Infinity : bel + 1, st === -1 ? Infinity : st + 2);
      } else {
        state.unsure = true;                              // SS3 keys (arrows, Home, F1–F4) or Alt+key
        i += next === 'O' ? 3 : 2;
      }
      continue;
    }
    if (char === SUBMIT_KEY || char === '\x03') endLine(state);
    else if (char === '\x15') { if (!state.unsure) endLine(state); }
    else if (char === '\x7f' || char === '\b') backspace(state);
    else if (char === '\n' || char >= ' ') state.draft += char;
    else state.unsure = true;
    i += char.length;
  }
  if (!hasDraft(state)) wake(state);
}

/**
 * Write what the person typed. Resolves once the bytes are in the PTY; the per-PTY queue keeps the order, so a
 * held-back submit key is never overtaken by later keystrokes.
 */
export function writeTerminalInput(args: {
  pty: Pty;
  data: string;
  submitSeparationMs: number;
  now?: () => number;
  delay?: (ms: number) => Promise<void>;
}): Promise<void> {
  const clock: Clock = { now: args.now ?? realClock.now, delay: args.delay ?? realClock.delay };
  const state = stateFor(args.pty);

  const run = state.queue.then(async () => {
    await keepSubmitApart(state, args.data, args.submitSeparationMs, clock);
    args.pty.write(args.data);
    wrote(state, args.data, clock);
    trackDraft(state, args.data);
  });

  state.queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** The PTY exited while a message was being typed: nothing more of it is written. */
class PtyExited extends Error {}

/**
 * Type a message for the host once the person has no draft (rule 2). `type` owns the queue until it settles, so
 * keystrokes the person makes meanwhile land after the whole message, its submit key included; each write keeps
 * rule 1 like the person's. `write(data, admit)` asks `admit` right before those bytes go in, after any wait.
 * Resolves `exited`, writing nothing more, when the PTY exits first — before the message or partway through it.
 */
export async function writeWhenNoDraft(
  pty: Pty,
  submitSeparationMs: number,
  type: (write: (data: string, admit?: () => void) => Promise<void>) => Promise<void> | void,
): Promise<'written' | 'exited'> {
  const state = stateFor(pty);
  const write = async (data: string, admit?: () => void) => {
    await keepSubmitApart(state, data, submitSeparationMs, realClock);
    // The wait above can outlast the PTY; a write to an exited one is dropped without a word.
    if (state.exited) throw new PtyExited();
    admit?.();
    pty.write(data);
    wrote(state, data, realClock);
  };
  for (;;) {
    if (state.exited) return 'exited';
    if (hasDraft(state)) {
      await new Promise<void>((resolve) => state.waiters.add(resolve));
      continue;
    }
    let outcome: 'written' | 'exited' | 'draft' = 'draft';
    const run = state.queue.then(async () => {
      // The person may have started a new line while this waited for its turn on the queue.
      if (state.exited) { outcome = 'exited'; return; }
      if (hasDraft(state)) return;
      try {
        await type(write);
        outcome = 'written';
      } catch (error) {
        if (!(error instanceof PtyExited)) throw error;
        outcome = 'exited';
      }
    });
    state.queue = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
    if (outcome !== 'draft') return outcome;
  }
}
