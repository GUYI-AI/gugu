import { sessionSummarySchema, transcriptTurnSchema, type AcpRuntimeApiContract, type SessionSummary, type TranscriptTurn } from '@gugu/session-core/acp';
import { ReplicaState } from '@gugu/session-wire';
import type { ContractClient } from '@gugu/session-wire/api';
import { z } from 'zod';
import { journalCommittedTurn, journalLineId, keepRunningTurn } from '@main/core/sessions/session-journal';
import { keepNativePromptReceipts } from '@main/core/sessions/native-prompt-receipts';
import { runningTurnIs, turnAsDrawn, turnEnded, watchSessionInserts } from '@main/core/sessions/session-inserts';
import { log } from '@main/lib/logger';

const sessionSummaryListSchema = z.record(z.string(), sessionSummarySchema);

/** How often a streaming turn's copy is written at most. */
const COPY_EVERY_MS = 1_000;

type Client = Pick<ContractClient<AcpRuntimeApiContract>, 'sessions' | 'session'>;

/**
 * Keeps the copy of each running turn (`@@@running-turn-copy` in session-journal.ts) as the runtime streams it, while
 * its session works. A commit ends the stream immediately. Only a successful journal write retires the copy.
 */
export async function watchRunningTurns(client: Client): Promise<{ committed(event: Parameters<typeof journalCommittedTurn>[0]): Promise<void>; dispose(): void }> {
  const watched = new Map<string, { providerId: string; replica: ReplicaState<TranscriptTurn | null>; timer: ReturnType<typeof setTimeout> | null; latest: TranscriptTurn | null }>();
  const committed = new Set<string>();
  const key = (sessionId: string, turn: TranscriptTurn) => `${sessionId}/${journalLineId(turn)}`;

  const write = (sessionId: string) => {
    const one = watched.get(sessionId);
    if (!one) return;
    one.timer = null;
    const turn = one.latest;
    if (!turn || turn.outcome || turn.endedAt !== undefined || committed.has(key(sessionId, turn))) return;
    // A prompt's receipt, and the turn it opened, are kept once the runtime has it, not when the turn ends: the record
    // gets the prompt before then, and a turn that never ends is never committed (`@@@turn-identity`).
    try { keepNativePromptReceipts(sessionId, turn); } catch (error) { log.warn('runningTurns: a running turn\'s receipts were not kept', { sessionId, error: String(error) }); }
    // As drawn: a host that dies in this turn leaves the messages sent into it where they stood.
    void keepRunningTurn(sessionId, one.providerId, turnAsDrawn(sessionId, turn)).catch((error: unknown) => log.warn('runningTurns: a running turn was not copied', { sessionId, error: String(error) }));
  };
  const watch = (sessionId: string, providerId: string) => {
    const one = {
      providerId,
      timer: null as ReturnType<typeof setTimeout> | null,
      latest: null as TranscriptTurn | null,
      replica: new ReplicaState<TranscriptTurn | null>(client.session.state({ sessionId }, 'activeTurn'), {
        schema: transcriptTurnSchema.nullable(),
        onChange: (turn) => {
          if (turn && committed.has(key(sessionId, turn))) return;
          one.latest = turn;
          runningTurnIs(sessionId, turn);
          one.timer ??= setTimeout(() => write(sessionId), COPY_EVERY_MS);
        },
      }),
    };
    watched.set(sessionId, one);
    void one.replica.ready.catch((error: unknown) => log.warn('runningTurns: a running turn could not be watched', { sessionId, error: String(error) }));
  };
  const unwatch = (sessionId: string) => {
    const one = watched.get(sessionId);
    if (!one) return;
    watched.delete(sessionId);
    if (one.timer) clearTimeout(one.timer);
    void one.replica.dispose();
  };
  const follow = (list: Record<string, SessionSummary>) => {
    const working = new Map(Object.values(list).filter(row => row.lifecycle === 'working' || row.lifecycle === 'cancelling').map(row => [row.sessionId, row.providerId]));
    for (const [sessionId, providerId] of working) if (!watched.has(sessionId)) watch(sessionId, providerId);
    for (const sessionId of [...watched.keys()]) if (!working.has(sessionId)) unwatch(sessionId);
  };

  const stopInserts = watchSessionInserts();
  const sessions = new ReplicaState<Record<string, SessionSummary>>(client.sessions.state(undefined, 'list'), { schema: sessionSummaryListSchema, onChange: follow });
  await sessions.ready;
  follow(sessions.current());
  return {
    async committed(event) {
      if (event.source === 'replay') return;
      const { sessionId, turn } = event;
      committed.add(key(sessionId, turn));
      const one = watched.get(sessionId);
      if (one?.timer && one.latest && journalLineId(one.latest) === journalLineId(turn)) {
        clearTimeout(one.timer);
        one.timer = null;
      }
      const drawn = turnAsDrawn(sessionId, turn);
      turnEnded(sessionId, turn);
      await journalCommittedTurn({ ...event, turn: drawn });
    },
    dispose() {
      stopInserts();
      void sessions.dispose();
      for (const sessionId of [...watched.keys()]) unwatch(sessionId);
    },
  };
}
