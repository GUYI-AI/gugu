import { createRPCController } from '@shared/lib/ipc/rpc';
import { viewStateService } from './view-state-service';

export const viewStateController = createRPCController({
  save: (key: string, snapshot: unknown): Promise<void> => {
    return viewStateService.save(key, snapshot);
  },
  restoreNavigation: (snapshot: unknown): Promise<unknown> => viewStateService.restoreNavigation(snapshot),
  getAll: (): Promise<Record<string, unknown>> => viewStateService.getAll(),
  getForRestore: async (sessionIds: string[]) => (await import('./restore-state')).readViewStateForRestore(sessionIds),
  del: (key: string): Promise<void> => viewStateService.del(key),
  reset: (): Promise<void> => viewStateService.reset(),
});
