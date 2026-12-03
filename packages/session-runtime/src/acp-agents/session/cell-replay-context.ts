import { withoutSessionContext, type TranscriptTurn } from '@gugu/session-core/acp';

/**
 * Replayed history without the session context Gugu sent in front of a prompt (`@@@replay-is-history`): an agent
 * replays it as the person's words, as one message of its own (Antigravity ACP 1.2.1) or joined with theirs.
 */
export function withoutReplayedContext(turns: readonly TranscriptTurn[]): TranscriptTurn[] {
  return turns.map((turn) => {
    let changed = false;
    const items = turn.items.flatMap((item) => {
      if (item.kind !== 'message' || item.role !== 'user') return [item];
      const text = withoutSessionContext(item.text);
      if (text === item.text) return [item];
      changed = true;
      return text ? [{ ...item, text, content: [{ type: 'text' as const, text }] }] : [];
    });
    return changed ? { ...turn, items } : turn;
  });
}
