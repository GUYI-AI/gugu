import { createRPCController } from '@shared/lib/ipc/rpc';
import { sessionDataOfAnotherAccount } from '@main/db/session-data-dir';
import { viewStateService } from './view-state-service';

let anotherAccountShown: (() => void) | undefined;
/** `listener` hears of each page that asks for an account whose data this process did not open. */
export function onAnotherAccountShown(listener: () => void): void {
  anotherAccountShown = listener;
}

export const viewStateController = createRPCController({
  save: (key: string, snapshot: unknown): Promise<void> => {
    return viewStateService.save(key, snapshot);
  },
  restoreNavigation: (snapshot: unknown): Promise<unknown> => viewStateService.restoreNavigation(snapshot),
  /** The entries of `accountId`; null while this process still has another account's data open. */
  getAll: async (accountId: string): Promise<Record<string, unknown> | null> => {
    const entries = await viewStateService.getAll();
    if (!sessionDataOfAnotherAccount(accountId)) return entries;
    anotherAccountShown?.();
    return null;
  },
  getForRestore: async (sessionIds: string[]) => (await import('./restore-state')).readViewStateForRestore(sessionIds),
  del: (key: string): Promise<void> => viewStateService.del(key),
  reset: (): Promise<void> => viewStateService.reset(),
});
