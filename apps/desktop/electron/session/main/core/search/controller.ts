import type { CommandPaletteQuery, SessionTurnQuery, WorkspaceFileSearchQuery } from '@shared/core/search';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { searchService } from './search-service';

export const searchController = createRPCController({
  commandPalette: (query: CommandPaletteQuery) => searchService.search(query),
  taskTurns: (query: SessionTurnQuery) => searchService.searchSessionTurns(query.query, query.limit),
  taskTurnIndexStatus: () => searchService.taskTurnIndexStatus(),
  searchWorkspaceFiles: (q: WorkspaceFileSearchQuery) =>
    searchService.searchFiles(q.workspaceId, q.query, q.limit),
});
