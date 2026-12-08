import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { folderTerminalChat, folderTerminalScope, type Terminal } from '@shared/core/terminals/terminals';
import { resolveSession } from '../projects/utils';
import { otherMachines } from '../sessions/session-family';
import { LocalTerminalProvider } from './impl/local-terminal-provider';
import type { TerminalProvider } from './terminal-provider';

/**
 * A group folder's terminals on this machine: the provider that runs them in that folder, and the ones open. They have no
 * row (a terminal row belongs to a session), so these are their record: they last while this machine's Gugu runs and a
 * window that comes back — a restarted desktop — finds them still there; closing the tab ends one.
 */
const folders = new Map<string, { provider: LocalTerminalProvider; open: Map<string, Terminal> }>();

/** Where a terminal's shell runs: its session's workspace, or one of a group's folders here (folderTerminalScope). */
export async function resolveTerminalScope(sessionId: string): Promise<{ provider: TerminalProvider; open?: Map<string, Terminal> }> {
  const session = resolveSession('', sessionId);
  if (session) return { provider: session.terminals };
  const chatId = folderTerminalChat(sessionId);
  if (!chatId) throw new Error('Session not mounted');
  if (!folders.has(sessionId)) {
    const path = (await otherMachines().groupFolders(chatId)).find((folder) => folderTerminalScope(chatId, folder) === sessionId);
    if (!path) throw new Error("This folder is not one of the group's folders on this machine");
    const provider = new LocalTerminalProvider({ projectId: IMPLICIT_SESSION_HOME_PROJECT_ID, scopeId: sessionId, sessionPath: path, ctx: new LocalExecutionContext() });
    if (!folders.has(sessionId)) folders.set(sessionId, { provider, open: new Map() });
  }
  return folders.get(sessionId)!;
}

/** The terminals open in a group folder here (empty for a session's id: its rows say). */
export function folderTerminalsOpen(sessionId: string): Terminal[] {
  return [...(folders.get(sessionId)?.open.values() ?? [])];
}
