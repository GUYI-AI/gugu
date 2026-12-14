import { DraftLine } from './draft-line';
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
 *    The draft is read from the bytes the person sends (`draft-line.ts`, through `terminal-input-tokens.ts`): the
 *    text itself while it is known exactly, otherwise *unknown*, which counts as a draft until the line ends for
 *    certain (Enter, Ctrl-C, Esc). Every mistake leans towards "there is a draft"; the message then waits. The
 *    cost: on a harness without mouse reporting, a terminal that turns the wheel into arrow keys makes scrolling
 *    leave the line unknown until it ends.
 */

const SUBMIT_KEY = '\r';

type InputState = {
  lastWriteAt: number;
  lastSubmitAt: number;
  queue: Promise<void>;
  /** The person's unsubmitted line (rule 2). */
  draft: DraftLine;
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
    draft: new DraftLine(),
    waiters: new Set(),
  };
  inputStates.set(pty, created);
  pty.onExit(() => {
    // Whatever waits on a draft here wakes and finds the PTY no longer writable; anything after starts clean.
    if (inputStates.get(pty) === created) inputStates.delete(pty);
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

/** Rule 2: follow the person's line through one write of theirs; messages waiting on it go once it has ended. */
function followPerson(state: InputState, data: string): void {
  state.draft.follow(data);
  if (!state.draft.open) wake(state);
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
    followPerson(state, args.data);
  });

  state.queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** The PTY exited while a message was being typed: nothing more of it is written. */
class PtyExited extends Error {}

type HostWrite = (data: string, admit?: () => void) => Promise<void>;

/**
 * Write admission for a host message: each write keeps rule 1, then — after any wait, right before the bytes go
 * in — re-checks that this same PTY still takes writes and asks `admit` at that moment. `isWritable` is the PTY's
 * own state, set when it is killed (e.g. `detachAll`) or exits, not the exit callback, which can come later; the
 * production wrapper drops a write to a dead process without a word, so this is the only place it is seen.
 */
function admittedWrite(state: InputState, pty: Pty, submitSeparationMs: number): HostWrite {
  return async (data, admit) => {
    await keepSubmitApart(state, data, submitSeparationMs, realClock);
    if (!pty.isWritable()) throw new PtyExited();
    admit?.();
    pty.write(data);
    wrote(state, data, realClock);
  };
}

/** One turn on the PTY's queue for a host message: `draft` when the person started a line meanwhile. */
function typeOnQueue(
  state: InputState,
  writable: () => boolean,
  type: () => Promise<void> | void,
): Promise<'written' | 'exited' | 'draft'> {
  const run = state.queue.then(async (): Promise<'written' | 'exited' | 'draft'> => {
    if (!writable()) return 'exited';
    if (state.draft.open) return 'draft';
    try {
      await type();
      return 'written';
    } catch (error) {
      if (error instanceof PtyExited) return 'exited';
      throw error;
    }
  });
  state.queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Type a message for the host once the person has no draft (rule 2). `type` owns the queue until it settles, so
 * keystrokes the person makes meanwhile land after the whole message, its submit key included; every write goes
 * through `admittedWrite`. Resolves `exited`, writing nothing more, when the PTY exits first — before the message
 * or partway through it.
 */
export async function writeWhenNoDraft(
  pty: Pty,
  submitSeparationMs: number,
  type: (write: HostWrite) => Promise<void> | void,
): Promise<'written' | 'exited'> {
  const state = stateFor(pty);
  const write = admittedWrite(state, pty, submitSeparationMs);
  for (;;) {
    if (!pty.isWritable()) return 'exited';
    if (state.draft.open) {
      await new Promise<void>((resolve) => state.waiters.add(resolve));
      continue;
    }
    const outcome = await typeOnQueue(state, () => pty.isWritable(), () => type(write));
    if (outcome !== 'draft') return outcome;
  }
}
