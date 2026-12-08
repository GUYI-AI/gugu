import { createRPCController, withSender } from '@shared/lib/ipc/rpc';
import { createTerminal } from './createTerminal';
import { deleteTerminal } from './deleteTerminal';
import { createFolderTerminal, deleteFolderTerminal } from './folder-terminals';
import { getTerminalsForSession } from './getTerminalsForSession';
import { getTerminalShellAvailability } from './getTerminalShellAvailability';
import { hydrateTerminal } from './hydrateTerminal';
import { renameTerminal } from './renameTerminal';

export const terminalsController = createRPCController({
  createTerminal,
  deleteTerminal,
  createFolderTerminal: withSender(createFolderTerminal),
  deleteFolderTerminal,
  getTerminalShellAvailability,
  hydrateTerminal,
  renameTerminal,
  getTerminalsForSession,
});
