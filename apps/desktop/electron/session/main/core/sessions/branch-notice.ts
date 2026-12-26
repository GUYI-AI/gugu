// The review page switched a folder's branch: every session working in that folder is told, the same way a renamed
// agent is (session-deferred-messages.ts): a working one now, the others with their next turn, without waking them.
// One key, so switching back and forth leaves only the last word.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { eq, isNull } from 'drizzle-orm';
import { buildSystemNoticeEnvelope, formatDeliveryTimestamp } from '@gugu/core/local/agent/deliveryEnvelope';
import { db } from '@main/db/client';
import { sessions, workspaces } from '@main/db/schema';
import { isRetiredRemoteWorkspace } from '../workspaces/resolve-workspace-kind';
import { deferToSession } from './session-deferred-messages';

const BRANCH_NOTICE_KEY = 'host:branch';

const inside = (folder: string, root: string) => {
  const relative = path.relative(root, folder);
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative));
};

/**
 * @param root the checkout that moved
 * @param roots every checkout of the repository: a session in one nested inside `root` is not in `root`
 */
export function tellSessionsInFolder(root: string, roots: readonly string[], content: string, now: Date = new Date()): void {
  const here = path.resolve(root);
  const nested = roots.map((other) => path.resolve(other)).filter((other) => other !== here && inside(other, here));
  const rows = db
    .select({ id: sessions.id, path: workspaces.path, kind: workspaces.kind, type: workspaces.type, location: workspaces.location })
    .from(sessions)
    .innerJoin(workspaces, eq(sessions.workspaceId, workspaces.id))
    .where(isNull(sessions.archivedAt))
    .all();
  const at = formatDeliveryTimestamp(now.toISOString());
  for (const row of rows) {
    if (!row.path || isRetiredRemoteWorkspace(row)) continue;
    const folder = path.resolve(row.path);
    if (!inside(folder, here) || nested.some((other) => inside(folder, other))) continue;
    const id = randomUUID();
    deferToSession({ sessionId: row.id, id, key: BRANCH_NOTICE_KEY, text: buildSystemNoticeEnvelope({ messageId: id, at, content, ref: 'branch' }) });
  }
}
