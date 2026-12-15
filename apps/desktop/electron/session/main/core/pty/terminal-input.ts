import type { Pty } from './pty';

/**
 * The one way input reaches an agent PTY: what a person types (`writeTerminalInput`) and what the host types for
 * a chat message (`writeHostInput`). Both run on one queue per PTY, so neither is cut into the middle of the other
 * and the order they were asked for is the order the harness reads.
 *
 * A submit stays a separate event in the byte stream (#4525), on both sides. When a submit key and the bytes next
 * to it arrive together, a harness can read them at once and settle the wrong composer: text right before it is
 * lost (Codex 0.147), and text right after it joins the line it submits (OpenCode 1.18, when its terminal still took typed
 * messages: an Enter and a chat message 1 ms later became one queued prompt). So a submit key waits until it is the harness's declared separation after
 * the previous write, and the next write waits as long after the submit key. Other text goes out at once;
 * harnesses that declare nothing pay nothing.
 *
 * ⚠️ This file does not know whether a person has an unsubmitted line in the TUI's composer, and must not guess it
 * from the bytes (owner, #5588 follow-up): a host message typed while a person is mid-line still joins their line.
 * Keeping the two apart belongs to a harness's own input channel, not to reading its terminal.
 */

const SUBMIT_KEY = '\r';

type InputState = {
  lastWriteAt: number;
  lastSubmitAt: number;
  queue: Promise<void>;
};

const inputStates = new WeakMap<Pty, InputState>();

function stateFor(pty: Pty): InputState {
  const existing = inputStates.get(pty);
  if (existing) return existing;
  const created: InputState = { lastWriteAt: 0, lastSubmitAt: 0, queue: Promise.resolve() };
  inputStates.set(pty, created);
  return created;
}

type Clock = { now: () => number; delay: (ms: number) => Promise<void> };

const realClock: Clock = {
  now: () => Date.now(),
  delay: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/** Hold `data` back until it is `separationMs` clear of the submit key next to it. */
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

/** Run `step` as the next turn on the PTY's queue; the queue goes on whether it succeeds or not. */
function onQueue<T>(state: InputState, step: () => Promise<T>): Promise<T> {
  const run = state.queue.then(step);
  state.queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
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
  return onQueue(state, async () => {
    await keepSubmitApart(state, args.data, args.submitSeparationMs, clock);
    args.pty.write(args.data);
    wrote(state, args.data, clock);
  });
}

/** The PTY stopped taking writes while a message was being typed: nothing more of it is written. */
class PtyExited extends Error {}

type HostWrite = (data: string, admit?: () => void) => Promise<void>;

/**
 * Write admission for a host message: each write keeps the separation, then — after any wait, right before the
 * bytes go in — re-checks that this same PTY still takes writes and asks `admit` at that moment. `isWritable` is the
 * PTY's own state, set when it is killed (e.g. `detachAll`) or exits, not the exit callback, which can come later;
 * the production wrapper drops a write to a dead process without a word, so this is the only place it is seen.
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

/**
 * Type a message for the host. `type` owns the queue until it settles, so keystrokes the person makes meanwhile land
 * after the whole message, its submit key included; every write goes through `admittedWrite`. Resolves `exited`,
 * writing nothing more, when the PTY stops taking writes first — before the message or partway through it.
 */
export function writeHostInput(
  pty: Pty,
  submitSeparationMs: number,
  type: (write: HostWrite) => Promise<void> | void,
): Promise<'written' | 'exited'> {
  const state = stateFor(pty);
  const write = admittedWrite(state, pty, submitSeparationMs);
  return onQueue(state, async (): Promise<'written' | 'exited'> => {
    if (!pty.isWritable()) return 'exited';
    try {
      await type(write);
      return 'written';
    } catch (error) {
      if (error instanceof PtyExited) return 'exited';
      throw error;
    }
  });
}
