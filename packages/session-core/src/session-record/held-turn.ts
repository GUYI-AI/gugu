import type { TranscriptTurn } from '../acp/client';

type Held = { held?: true; children?: readonly Held[] };

/**
 * Whether a page sent this turn as its folded form (transport-trim `folded-form`): some of what its folds show when
 * opened was left out. A reader that brings a row of such a turn on screen from behind a fold reads the turn again,
 * whole, and fills the items that are still held.
 */
export function turnHeld(turn: TranscriptTurn): boolean {
  return turn.items.some(itemHeld);
}

export function itemHeld(item: TranscriptTurn['items'][number]): boolean {
  const held = (node: Held): boolean => node.held === true || node.children?.some(held) === true;
  return held(item as Held);
}
