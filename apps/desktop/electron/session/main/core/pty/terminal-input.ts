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
 *    The draft is read from the bytes the person sends, nothing else:
 *    - It opens with printable text (bracketed-paste content included) and newlines typed inside it.
 *    - Backspace takes one character off.
 *    - Enter, Ctrl-C, Ctrl-U and a lone Esc end it.
 *    - Escape sequences (arrows, focus reports, mouse reports — OpenCode turns mouse reporting on — and the
 *      terminal's own answers to a TUI's queries, such as colour reports) and other control keys do not count.
 *    The count is an approximation: a word deleted with Ctrl-W or Alt-Backspace, or text deleted after moving the
 *    cursor, is still counted. It can only err towards "there is a draft", so a message then waits until the
 *    person presses Enter, Ctrl-U or Esc. It never writes into text that is still there.
 */

const SUBMIT_KEY = '\r';
const ESC = '\x1b';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

type InputState = {
  lastWriteAt: number;
  lastSubmitAt: number;
  queue: Promise<void>;
  /** Characters the person has typed since their line last ended. */
  draft: number;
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
    draft: 0,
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

/** Follow the person's line through one write of theirs (see rule 2). */
function trackDraft(state: InputState, data: string): void {
  let i = 0;
  while (i < data.length) {
    if (state.inPaste) {
      if (data.startsWith(PASTE_END, i)) {
        state.inPaste = false;
        i += PASTE_END.length;
      } else {
        state.draft += 1;
        i += 1;
      }
      continue;
    }
    if (data.startsWith(PASTE_START, i)) {
      state.inPaste = true;
      i += PASTE_START.length;
      continue;
    }
    const char = data[i];
    if (char === ESC) {
      const next = data[i + 1];
      if (next === undefined) {
        state.draft = 0;                                  // a lone Esc
        i += 1;
      } else if (next === '[') {                          // CSI: parameters, then one final byte @..~
        let end = i + 2;
        while (end < data.length && !/[@-~]/.test(data[end])) end += 1;
        i = end + 1;
      } else if (next === ']' || next === 'P' || next === '_' || next === '^') {
        // OSC / DCS / APC / PM: a string up to BEL or ST. The terminal sends these itself, e.g. its answers to
        // the colour queries a TUI makes at startup (`ESC ] 10 ; rgb:… ESC \\`) — never typing.
        const bel = data.indexOf('\x07', i + 2);
        const st = data.indexOf(`${ESC}\\`, i + 2);
        const ends = [bel === -1 ? Infinity : bel + 1, st === -1 ? Infinity : st + 2];
        i = Math.min(data.length, ...ends);
      } else {
        i += next === 'O' ? 3 : 2;                         // SS3 (application cursor keys) or Alt+key
      }
      continue;
    }
    if (char === SUBMIT_KEY || char === '\x03' || char === '\x15') state.draft = 0;
    else if (char === '\x7f' || char === '\b') state.draft = Math.max(0, state.draft - 1);
    else if (char === '\n' || char >= ' ') state.draft += 1;
    i += 1;
  }
  if (state.draft === 0) wake(state);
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

/**
 * Type a message for the host once the person has no draft (rule 2). `type` owns the queue until it settles, so
 * keystrokes the person makes meanwhile land after the whole message, its submit key included; each write keeps
 * rule 1 like the person's. Resolves `exited` when the PTY exits first, without writing.
 */
export async function writeWhenNoDraft(
  pty: Pty,
  submitSeparationMs: number,
  type: (write: (data: string) => Promise<void>) => Promise<void> | void,
): Promise<'written' | 'exited'> {
  const state = stateFor(pty);
  const write = async (data: string) => {
    await keepSubmitApart(state, data, submitSeparationMs, realClock);
    pty.write(data);
    wrote(state, data, realClock);
  };
  for (;;) {
    if (state.exited) return 'exited';
    if (state.draft > 0) {
      await new Promise<void>((resolve) => state.waiters.add(resolve));
      continue;
    }
    let outcome: 'written' | 'exited' | 'draft' = 'draft';
    const run = state.queue.then(async () => {
      // The person may have started a new line while this waited for its turn on the queue.
      if (state.exited) { outcome = 'exited'; return; }
      if (state.draft > 0) return;
      await type(write);
      outcome = 'written';
    });
    state.queue = run.then(
      () => undefined,
      () => undefined,
    );
    await run;
    if (outcome !== 'draft') return outcome;
  }
}
