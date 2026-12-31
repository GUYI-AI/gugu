import type { TranscriptTurn } from '../acp/models/turns/turn';

/**
 * @@@one-view - a session's turns as they stood at one moment: those of places `first`…`stored` are in the store, `tail`
 * holds the rest. A turn only ever goes from the tail to the store, and keeps its place there, so what a view names
 * stays readable however far the session runs on: each turn of it is in the store or in `tail`, never in both or in
 * neither. Every reader of more than the tail takes one before its first read, and reads by it alone.
 */
export type TurnView = { readonly first: number; readonly stored: number; readonly tail: readonly TranscriptTurn[] };

/** Every turn of a view once, oldest first: the stored ones `step` places at a time, then the tail. `read` fails once the turns were replaced. */
export async function* walkTurns(view: TurnView, step: number, read: (from: number, to: number) => Promise<TranscriptTurn[]>): AsyncGenerator<TranscriptTurn[]> {
  for (let from = view.first; from < view.stored;) {
    const to = Math.min(from + step, view.stored);
    yield await read(from, to);
    from = to;
  }
  yield [...view.tail];
}
