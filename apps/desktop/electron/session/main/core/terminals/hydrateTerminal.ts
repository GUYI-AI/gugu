import { and, eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { terminals } from '@main/db/schema';
import { mapTerminalRowToTerminal } from './core';
import { resolveTerminalScope } from './terminal-scope';

export async function hydrateTerminal({
  projectId,
  sessionId,
  terminalId,
}: {
  projectId: string;
  sessionId: string;
  terminalId: string;
}): Promise<void> {
  const scope = await resolveTerminalScope(sessionId);
  if (scope.open) {
    const open = scope.open.get(terminalId);
    if (!open) throw new Error('Terminal not found');
    return scope.provider.spawnTerminal(open, undefined, { restored: true });
  }

  const [row] = await db
    .select()
    .from(terminals)
    .where(
      and(
        eq(terminals.id, terminalId),
        eq(terminals.projectId, projectId),
        eq(terminals.sessionId, sessionId)
      )
    )
    .limit(1);
  if (!row) throw new Error('Terminal not found');

  await scope.provider.spawnTerminal(mapTerminalRowToTerminal(row), undefined, { restored: true });
}
