/**
 * StreamContext — per-message streaming animation state.
 *
 * Provided by every row that draws a reply's blocks (AssistantRender, and the
 * conversation bubble the agent-conversation layout draws replies in) while the
 * message is streaming; null for messages that mount committed. A context value
 * is read once, so a row whose message commits keeps it: readers check
 * `streaming()` before animating.
 *
 * `frontier` maps blockId → number of characters already painted on the
 * previous render. An html block fades only the text past it, not text that was
 * already visible.
 *
 * Only text that arrives while the row is on screen fades. What the reply already
 * says when its row mounts (a reply switched back to mid-stream, or the first
 * chunk) is drawn as it is: a block first painted before the reply grew starts
 * its frontier at its whole length.
 *
 * The Map is shared by reference — the html block writes into it each time it
 * paints, so the next streaming tick finds the correct frontier without any
 * extra reactivity.
 *
 * `streaming` is a reactive accessor (not a plain value): a Solid context value
 * is not reactive when swapped.
 */

import { createContext, untrack, useContext } from 'solid-js';
import type { Accessor } from 'solid-js';

type StreamAnimation = {
  /** blockId → count of characters that were already visible on the previous render. */
  frontier: Map<string, number>;
  /**
   * Reactive accessor: true while the parent message is still streaming,
   * false once the message commits.
   */
  streaming: Accessor<boolean>;
  /** True once the reply's text differs from what it was when the row mounted. */
  grewSinceMount: Accessor<boolean>;
};

export const StreamContext = createContext<StreamAnimation | null>(null);

/** Returns the current StreamAnimation, or null outside a streaming row. */
export const useStreamAnimation = (): StreamAnimation | null => useContext(StreamContext);

/**
 * One row's StreamAnimation, made once per mounted row: its frontier persists across streaming chunks because the
 * row stays mounted while its message grows.
 */
export function createStreamAnimation(text: Accessor<string>, streaming: Accessor<boolean>): StreamAnimation {
  const mounted = untrack(text);
  return { frontier: new Map(), streaming, grewSinceMount: () => text() !== mounted };
}
