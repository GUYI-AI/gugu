import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { folderTerminalChat, folderTerminalScope, type Terminal } from '@shared/core/terminals/terminals';
import { resolveSession } from '../projects/utils';
import { otherMachines } from '../sessions/session-family';
import { sessionService } from '../sessions/session-service';
import { LocalTerminalProvider } from './impl/local-terminal-provider';
import type { TerminalProvider } from './terminal-provider';

// No row (terminals.session_id references sessions): the open ones are the record; they outlive a desktop restart.
const folders = new Map<string, { provider: LocalTerminalProvider; open: Map<string, Terminal> }>();

export async function resolveTerminalScope(sessionId: string): Promise<{ provider: TerminalProvider; open?: Map<string, Terminal> }> {
  const chatId = folderTerminalChat(sessionId);
  // A host started again has nothing mounted, while the page still shows the session and asks for its terminals.
  if (!chatId && !resolveSession('', sessionId)) await sessionService.ensureSessionMounted(sessionId);
  const session = resolveSession('', sessionId);
  if (session) return { provider: session.terminals };
  if (!chatId) throw new Error('Session not mounted');
  if (!folders.has(sessionId)) {
    const path = (await otherMachines().groupFolders(chatId)).find((folder) => folderTerminalScope(chatId, folder) === sessionId);
    if (!path) throw new Error("This folder is not one of the group's folders on this machine");
    const provider = new LocalTerminalProvider({ projectId: IMPLICIT_SESSION_HOME_PROJECT_ID, scopeId: sessionId, sessionPath: path, ctx: new LocalExecutionContext() });
    if (!folders.has(sessionId)) folders.set(sessionId, { provider, open: new Map() });
  }
  return folders.get(sessionId)!;
}

export function folderTerminalsOpen(sessionId: string): Terminal[] {
  return [...(folders.get(sessionId)?.open.values() ?? [])];
}
