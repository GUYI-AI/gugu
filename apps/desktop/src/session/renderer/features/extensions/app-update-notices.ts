import { reaction } from 'mobx';
import { dismissNotice, notify } from '@/lib/notices';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { compareExtensionVersions } from '@shared/extensions/manifest';
import type { AppAutoUpdate, AppsAutoUpdated } from '@shared/extensions/marketEvents';
import { peekInstalledAppsTracked } from './installed-extensions';

/** Cards for updates that wait for the person, by App: the version each waits on. */
const asking = new Map<string, string>();
/** `id@version` cards the person closed: not put back by the next pass of this run. */
const closed = new Set<string>();
const watched = new Set<string>();
/** The Apps updated in this run, by host, until the person closes their notice: one notice names them all. */
const updatedThisRun = new Map<string, Map<string, AppAutoUpdate>>();

const asksKey = (id: string) => `app-update-asks:${id}`;
// Loaded when pressed: this module is also the phone App store's (phoneApps.ts), which does not take the link router in.
const openAppPage = async (id: string) => (await import('@/lib/guguLinks')).followLink({ kind: 'app-detail', extensionId: id });

/**
 * What a pass of auto-update did on a host (desktop main's auto-update-apps.ts, the phone's phoneApps.ts), as notices in the
 * bell (owner 11-30: 「走一条消息通知在 notification 里面，正常 app 自动更新完也可以送一条通知」, the market dot gone):
 * the Apps updated in this run, one notice however many passes; each update that asks for more, a card of its own until it
 * is allowed — the App's page, where its 「更新」 asks — or closed.
 */
export function noticeAppsAutoUpdated(hostKey: string, pass: AppsAutoUpdated): void {
  const apps = peekInstalledAppsTracked(hostKey);
  const nameOf = (id: string) => apps?.appName(id) ?? id;
  if (pass.updated.length > 0) {
    const updated = updatedThisRun.get(hostKey) ?? new Map<string, AppAutoUpdate>();
    updatedThisRun.set(hostKey, updated);
    for (const update of pass.updated) updated.set(update.id, update);
    const all = [...updated.values()];
    notify({
      key: `apps-auto-updated:${hostKey}`,
      ongoing: true,
      tier: 'info',
      // Words read when the card is drawn (NoticeText): it stays up across a language switch.
      title: () => all.length === 1
        ? translateSessionMessage('extensions.autoUpdatedOne', { name: nameOf(all[0]!.id), version: all[0]!.version })
        : translateSessionMessage('extensions.autoUpdatedMany', { count: all.length, names: new Intl.ListFormat(apps?.locale, { type: 'conjunction' }).format(all.map((update) => nameOf(update.id))) }),
      onDismiss: () => updatedThisRun.delete(hostKey),
    });
  }
  for (const { id, from, version } of pass.asks) {
    if (closed.has(`${id}@${version}`)) continue;
    asking.set(id, version);
    notify({
      key: asksKey(id),
      ongoing: true,
      tier: 'warning',
      title: () => translateSessionMessage('extensions.autoUpdateAsks', { name: nameOf(id), version, from }),
      action: { label: () => translateSessionMessage('extensions.autoUpdateAsksAction'), onClick: () => void openAppPage(id) },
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
