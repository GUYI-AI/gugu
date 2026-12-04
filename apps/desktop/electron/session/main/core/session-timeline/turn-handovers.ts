import type { TurnHandover } from '@gugu/session-core/session-record/contract';
import type { TurnHandoverCounts } from '@shared/resource-monitor';

/**
 * How often a running turn gave way to the agent's record of it under the runtime's name (`kept`) or kept the record's
 * own (`@@@turn-identity`), by harness, since the app started. Numbers and fixed names only: no session, no words.
 */
const counts: TurnHandoverCounts = {};

export function countTurnHandover(harness: string, outcome: TurnHandover): void {
  const byOutcome = (counts[harness] ??= {});
  byOutcome[outcome] = (byOutcome[outcome] ?? 0) + 1;
}

export function turnHandoverCounts(): TurnHandoverCounts {
  return Object.fromEntries(Object.entries(counts).map(([harness, byOutcome]) => [harness, { ...byOutcome }]));
}
