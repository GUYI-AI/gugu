import { onMachineEvent, rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { appsAutoUpdatedChannel, marketRefreshedChannel } from '@shared/extensions/marketEvents';
import { marketChanged } from './market-replicas';
import { noticeAppsAutoUpdated } from './app-update-notices';
import { LOCAL_HOST, marketUpdates } from './installed-apps';

/**
 * `marketUpdates('local')` follows the market catalog in hand: read at start and whenever a fetch changed it. ❌ 轮询。
 * What main's auto-update did with it is told in the bell (app-update-notices.ts).
 */
export function wireMarketRefresh(): void {
  onMachineEvent(null, appsAutoUpdatedChannel, (pass) => noticeAppsAutoUpdated(LOCAL_HOST, pass));
  onMachineEvent(null, marketRefreshedChannel, (refreshed) => {
    if (refreshed.outcome !== 'changed') return;
    // The catalog can change while no market view is subscribed.
    marketChanged(LOCAL_HOST, refreshed.fetchedAt);
    void marketUpdates.refresh(LOCAL_HOST);
  });
  void marketUpdates.refresh(LOCAL_HOST);
  void rpc.extensions.marketRefresh().catch((error: unknown) => {
    log.warn('App market refresh at startup not asked:', error);
  });
}
