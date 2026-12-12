import { and, eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { terminals } from '@main/db/schema';
import { folderTerminalChat } from '@shared/core/terminals/terminals';
import { resolveSession } from '../projects/utils';
import { resolveTerminalScope } from './terminal-scope';

export async function deleteTerminal({
  projectId,
  sessionId,
  terminalId,
}: {
  projectId: string;
  sessionId: string;
  terminalId: string;
}) {
  await db
    .delete(terminals)
    .where(
      and(
        eq(terminals.id, terminalId),
        eq(terminals.projectId, projectId),
        eq(terminals.sessionId, sessionId)
      )
    );

  if (!resolveSession(projectId, sessionId) && !folderTerminalChat(sessionId)) return;
  const scope = await resolveTerminalScope(sessionId);
  scope.open?.delete(terminalId);
  await scope.provider.killTerminal(terminalId);
}
