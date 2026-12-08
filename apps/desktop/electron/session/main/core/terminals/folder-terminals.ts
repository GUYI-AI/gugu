import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '@shared/core/projects/session-home-project';
import { FOLDER_TERMINAL_SCOPE, type CreateFolderTerminalParams } from '@shared/core/terminals/terminals';
import { folderKey } from '../sessions/group-folders';
import { otherMachines } from '../sessions/session-family';
import { appSettingsService } from '../settings/settings-service';
import { LocalTerminalProvider } from './impl/local-terminal-provider';

/**
 * Each open folder terminal: the provider that runs its shell in that folder, and the connection (sender) that opened it.
 * There is no record of one, so nothing can reach its shell again once that connection is gone: it ends with it
 * (`endFolderTerminalsOf`, called where a connection closes, as a session's subscriptions are released).
 */
const open = new Map<string, { provider: LocalTerminalProvider; sender: number }>();

/**
 * A shell in one of a group's folders on this machine (FOLDER_TERMINAL_SCOPE): the same provider a session's terminal
 * runs on, with the folder as its directory. Only a folder the group has mounted here — the mounts the account records
 * for this device, as a child agent born in the group is placed (spawn-actions.ts).
 */
export async function createFolderTerminal(sender: number, { id, chatId, path, initialSize }: CreateFolderTerminalParams): Promise<void> {
  const folders = await otherMachines().groupFolders(chatId);
  if (!folders.some((folder) => folderKey(folder) === folderKey(path))) {
    throw new Error(`${path} is not one of this group's folders on this machine`);
  }
  if (open.has(id)) return;
  const provider = new LocalTerminalProvider({
    projectId: IMPLICIT_SESSION_HOME_PROJECT_ID,
    scopeId: FOLDER_TERMINAL_SCOPE,
    sessionPath: path,
    ctx: new LocalExecutionContext(),
  });
  open.set(id, { provider, sender });
  const { defaultShell } = await appSettingsService.get('terminal');
  const terminal = { id, projectId: IMPLICIT_SESSION_HOME_PROJECT_ID, sessionId: FOLDER_TERMINAL_SCOPE, shellId: defaultShell, name: '' };
  await provider.spawnTerminal(terminal, initialSize).catch((error: unknown) => {
    open.delete(id);
    throw error;
  });
}

/** Its tab closed (or its shell ended): the shell goes with it. */
export async function deleteFolderTerminal({ id }: { id: string }): Promise<void> {
  const entry = open.get(id);
  open.delete(id);
  await entry?.provider.killTerminal(id);
}

/** The connection that opened them closed (another computer's window went, its link dropped): their shells go too. */
export function endFolderTerminalsOf(sender: number): void {
  for (const [id, entry] of open) if (entry.sender === sender) void deleteFolderTerminal({ id });
}
