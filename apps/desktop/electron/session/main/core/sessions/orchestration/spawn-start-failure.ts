import { eq } from 'drizzle-orm';
import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import type { SerializedError } from '@gugu/core/local/session-life/types';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import type { PendingRow } from '../session-life-adapter';
import { lifeStore } from '../session-pending';
import { sessionSpawnerId } from '../utils';
import { spawnAnswered } from './child-session';

/**
 * A session tells its spawner something, on this machine or another: `session_message` sent as that session. `defer`: kept
 * until the spawner next works, without waking it.
 */
export type TellSpawner = (
  from: { sessionId: string; projectId: string; workspaceId: string }, spawnerId: string, text: string, delivery?: 'defer',
) => Promise<void>;

/**
 * A child whose start failed with its spawner's message still queued says so to the spawner: `session_spawn` answered
 * before the start, so nothing else would. It is told once until the session starts, whatever is retried or sent meanwhile.
 */
export async function tellSpawnerOfFailedStart(rows: readonly PendingRow[], cause: SerializedError, tell: TellSpawner): Promise<void> {
  const waiting = rows.filter((row) => row.kind === 'session-direct' && row.state === 'queued');
  if (!waiting.length) return;
  const [child] = await db.select().from(sessions).where(eq(sessions.id, waiting[0]!.sessionId)).limit(1);
  const spawnerId = child && sessionSpawnerId(child);
  if (!child?.workspaceId || !spawnerId) return;
  const fromSpawner = (row: PendingRow) => readDeliveryEnvelope(row.message.text)?.segments[0]?.facts?.fromId === `session:${spawnerId}`;
  const first = waiting.find(fromSpawner);
  // An older message of its still queued was in an earlier report: it has been told, and what it sends after that adds nothing.
  if (!first || lifeStore.unaccepted(child.id).some((row) => row.state === 'queued' && row.seq < first.seq && fromSpawner(row))) return;
  // A spawn that failed whole told its caller with the error, and this session is already on its way out.
  if (!await spawnAnswered(child.id)) return;
  const [spawner] = await db.select({ archivedAt: sessions.archivedAt, hold: sessions.lifeHold }).from(sessions).where(eq(sessions.id, spawnerId)).limit(1);
  if (spawner?.archivedAt) return;
  await tell({ sessionId: child.id, projectId: child.projectId, workspaceId: child.workspaceId }, spawnerId,
    `This session did not start: ${cause.message}\n`
    + 'What you sent it is still queued and runs by itself once the session starts. Do not send it again, and do not spawn '
    + 'another session for this work. If the reason needs a person, tell your owner.',
    // A person stopped the spawner: this is no reason to run it again.
    ...(spawner?.hold?.reason === 'user-stop' ? ['defer' as const] : []));
}
