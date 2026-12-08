import { eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { terminals } from '@main/db/schema';
import { folderTerminalChat, type Terminal } from '@shared/core/terminals/terminals';
import { mapTerminalRowToTerminal } from './core';
import { folderTerminalsOpen } from './terminal-scope';

/** `_projectId`: only how the caller's window routes the call to the machine that has the terminals (machine-routing.ts). */
export async function getTerminalsForSession(sessionId: string, _projectId?: string): Promise<Terminal[]> {
  if (folderTerminalChat(sessionId)) return folderTerminalsOpen(sessionId);
  const rows = await db.select().from(terminals).where(eq(terminals.sessionId, sessionId));
  return rows.map(mapTerminalRowToTerminal);
}
