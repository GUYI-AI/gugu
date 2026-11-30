import { reaction } from 'mobx';
import { followLink } from '@/lib/guguLinks';
import { dismissNotice, notify } from '@/lib/notices';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { compareExtensionVersions } from '@shared/extensions/manifest';
import type { AppsAutoUpdated } from '@shared/extensions/marketEvents';
import { peekInstalledAppsTracked } from './installed-extensions';

/** Cards for updates that wait for the person, by App: the version each waits on. */
const asking = new Map<string, string>();
/** `id@version` cards the person closed: not put back by the next pass of this run. */
const closed = new Set<string>();
const watched = new Set<string>();

const asksKey = (id: string) => `app-update-asks:${id}`;

/**
 * What a pass of auto-update did on a host (desktop main's auto-update-apps.ts, the phone's phoneApps.ts), as notices in the
 * bell (owner 11-30: 「走一条消息通知在 notification 里面，正常 app 自动更新完也可以送一条通知」, the market dot gone):
 * the Apps updated, one notice however many; each update that asks for more, a card of its own until it is allowed — the
 * App's page, where its 「更新」 asks — or closed.
 */
export function noticeAppsAutoUpdated(hostKey: string, pass: AppsAutoUpdated): void {
  const nameOf = (id: string) => peekInstalledAppsTracked(hostKey)?.appName(id) ?? id;
  if (pass.updated.length > 0) {
    const [one] = pass.updated;
    notify({
      key: `apps-auto-updated:${hostKey}`,
      ongoing: true,
      tier: 'info',
      title: pass.updated.length === 1
        ? translateSessionMessage('extensions.autoUpdatedOne', { name: nameOf(one!.id), version: one!.version })
        : translateSessionMessage('extensions.autoUpdatedMany', { count: pass.updated.length, names: pass.updated.map((update) => nameOf(update.id)).join(', ') }),
    });
  }
  for (const { id, from, version } of pass.asks) {
    if (closed.has(`${id}@${version}`)) continue;
    asking.set(id, version);
    notify({
      key: asksKey(id),
      ongoing: true,
      tier: 'warning',
      title: translateSessionMessage('extensions.autoUpdateAsks', { name: nameOf(id), version, from }),
      action: { label: translateSessionMessage('extensions.autoUpdateAsksAction'), onClick: () => void followLink({ kind: 'app-detail', extensionId: id }) },
      onDismiss: () => { closed.add(`${id}@${version}`); asking.delete(id); },
    });
  }
  // Allowed on the App's page, or the App gone: its card goes.
  if (pass.asks.length > 0 && !watched.has(hostKey)) {
    watched.add(hostKey);
    reaction(() => peekInstalledAppsTracked(hostKey), (apps) => {
      if (!apps) return;
      for (const [id, version] of asking) {
        const installed = apps.manifestFor(id);
        if (installed && compareExtensionVersions(installed.version, version) < 0) continue;
        asking.delete(id);
        dismissNotice(asksKey(id));
      }
    });
  }
}
