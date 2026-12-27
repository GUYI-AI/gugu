import type { SerializedError } from '@gugu/core/local/session-life/types';
import type { PendingRow } from './session-life-adapter';
import type { TellSpawner } from './orchestration/spawn-start-failure';
import { log } from '@main/lib/logger';

/**
 * What only the gugu host can do for a pending row's cloud sources: mark them read once the agent accepted the row,
 * and tell the sources once that it could not. Registered by the host at boot, like the MCP injector.
 */
interface SessionLifeSourceHost {
  markRead(row: PendingRow): Promise<void>;
  reportFailure(rows: readonly PendingRow[], cause: SerializedError): Promise<void>;
  tellSpawner: TellSpawner;
  /** A person let a failed or unknown row go: its sources are settled, so nothing hands them over again. */
  letGo(row: PendingRow): Promise<void>;
  /** The agent accepted the row (its sources are read) and the turn it ran for it failed. */
  reportTurnFailure(row: PendingRow, cause: unknown): Promise<void>;
}

let host: SessionLifeSourceHost | null = null;

export function setSessionLifeSourceHost(next: SessionLifeSourceHost | null): void {
  host = next;
}

/**
 * What follows a row's accepted receipt (`markRead`, once per accepted row): a session-direct message is a task exchange
 * (its views and the delivery activity hear of it); a row's cloud sources are marked read.
 * A row without sources has nothing to mark or report outside this device; its receipt is the whole story.
 */
export const sessionLifeSources: Omit<SessionLifeSourceHost, 'tellSpawner'> = {
  async markRead(row) {
    if (row.message.delivery?.origin === 'manual') {
      (await import('../asks')).withdrawHarnessQuestions(row.sessionId, row.sentAt);
    }
    if (row.kind === 'session-direct') {
      (await import('./sendMessage')).sessionDirectAccepted(row.sessionId, { id: row.message.id, text: row.message.text });
    }
    if (!row.sources.length) return;
    if (!host) throw new Error('session-life source host is not installed');
    await host.markRead(row);
  },
  async reportFailure(rows, cause) {
    // Not awaited: it waits for the spawn to answer, which may itself be waiting for this session to be torn down.
    void import('./orchestration/spawn-start-failure').then(async ({ tellSpawnerOfFailedStart }) => {
      if (host) await tellSpawnerOfFailedStart(rows, cause, host.tellSpawner);
    }).catch((error: unknown) => log.error('a session that did not start could not tell its spawner', { sessionId: rows[0]?.sessionId, error: String(error) }));
    const sourced = rows.filter(row => row.sources.length);
    if (!sourced.length) return;
    if (!host) throw new Error('session-life source host is not installed');
    await host.reportFailure(sourced, cause);
  },
  async letGo(row) {
    if (!row.sources.length) return;
    if (!host) throw new Error('session-life source host is not installed');
    await host.letGo(row);
  },
  async reportTurnFailure(row, cause) {
    if (!row.sources.length) return;
    if (!host) throw new Error('session-life source host is not installed');
    await host.reportTurnFailure(row, cause);
  },
};
