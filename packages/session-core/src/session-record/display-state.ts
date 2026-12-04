import { initialState, type ParserState } from '../acp/reducer/reducer';
import type { DisplayHead, DisplayTurn } from './display-contract';
import type { TimelineArchive } from './timeline';

export type DisplayTurnControl = { agents: ParserState['agents']; plan: ParserState['plan']; active: boolean };

/** Restore only the visible window. The decoder and historical keys are resumed independently from disk. */
export function displayWindowState(head: DisplayHead, rows: readonly DisplayTurn[], version: number): TimelineArchive | null {
  if (!head.resume) return null;
  const data = head.state.data as { parser: Omit<ParserState, 'transcript' | 'agents' | 'plan'> };
  const last = rows.at(-1);
  const current = last?.control as DisplayTurnControl | undefined;
  const active = current?.active ? last!.turn : null;
  const agents = rows.flatMap(row => (row.control as DisplayTurnControl | undefined)?.agents ?? []);
  return {
    version, sourceBytes: head.sourceBytes, resume: head.resume,
    epoch: head.epoch, seq: head.state.seq, lastAt: head.state.lastAt,
    lastBoundaryMessageId: head.state.lastBoundaryMessageId,
    parser: { ...initialState(), ...data.parser, agents, plan: current?.plan ?? null,
      transcript: { committed: rows.filter(row => row.turn !== active).map(row => row.turn), active } },
    seenKeys: [], settlements: rows.flatMap(row => row.settlements ?? []),
    settlementSeq: rows.flatMap(row => (row.settlements ?? []).map(one => [one.itemId, row.published.touchedSeq] as const)),
    removed: [], recentActions: [], published: rows.map(row => ({ turnId: row.turn.id, ...row.published })),
    images: rows.flatMap(row => row.images.map(image => [image.itemId, image.refs] as const)),
  };
}
