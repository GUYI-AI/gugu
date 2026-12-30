import { reaction } from 'mobx';
import { dismissNotice, notify, persistentNotices, withdrawNotice } from '@/lib/notices';
import { onAccountChange } from '@/lib/replica';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { compareExtensionVersions } from '@shared/extensions/manifest';
import type { AppAutoUpdate, AppsAutoUpdated } from '@shared/extensions/marketEvents';
import { peekInstalledAppsTracked } from './installed-apps';

/** Cards for updates that wait for the person, by App: the version each waits on. */
const asking = new Map<string, string>();
const watched = new Set<string>();
/** The Apps updated since the person last read the notice, by host: one notice names them all. */
const updatedThisRun = new Map<string, Map<string, AppAutoUpdate>>();
/** Which notice of a host is current: a new one once the person has read the last (its key carries this number). */
const updatedNotice = new Map<string, number>();
const updatedKey = (hostKey: string) => `apps-auto-updated:${hostKey}#${updatedNotice.get(hostKey) ?? 0}`;

const asksKey = (id: string, version: string) => `app-update-asks:${id}@${version}`;

// The Apps are the account's: its notices leave with it, and its next process says what still waits.
onAccountChange(() => {
  for (const hostKey of updatedThisRun.keys()) withdrawNotice(updatedKey(hostKey));
  for (const [id, version] of asking) withdrawNotice(asksKey(id, version));
  updatedThisRun.clear();
  asking.clear();
});
// Loaded when pressed: this module is also the phone App store's (phoneApps.ts), which does not take the link router in.
const openAppPage = async (id: string) => (await import('@/lib/guguLinks')).followLink({ kind: 'app-detail', extensionId: id });

/**
 * What a pass of auto-update did on a host (desktop main's auto-update-apps.ts, the phone's phoneApps.ts), as notices in the
 * bell (owner 11-30: 「走一条消息通知在 notification 里面，正常 app 自动更新完也可以送一条通知」, the market dot gone):
 * the Apps updated since the person last read about them, one notice however many passes; each update that asks for more,
 * a card of its own until it is allowed — the App's page, where its 「更新」 asks — or closed.
 */
export function noticeAppsAutoUpdated(hostKey: string, pass: AppsAutoUpdated): void {
  const apps = peekInstalledAppsTracked(hostKey);
  const nameOf = (id: string) => apps?.appName(id) ?? id;
  if (pass.updated.length > 0) {
    // Updated in place while unread; once read, what comes next is news: a new notice, naming only the new Apps.
    if (persistentNotices.read().some((notice) => notice.key === updatedKey(hostKey) && notice.read)) {
      updatedNotice.set(hostKey, (updatedNotice.get(hostKey) ?? 0) + 1);
      updatedThisRun.delete(hostKey);
    }
    // The first news of this run: the key's number starts over, and a card closed in an earlier run was about other Apps.
    if (!updatedThisRun.has(hostKey)) dismissNotice(updatedKey(hostKey));
    const updated = updatedThisRun.get(hostKey) ?? new Map<string, AppAutoUpdate>();
    updatedThisRun.set(hostKey, updated);
    for (const update of pass.updated) updated.set(update.id, update);
    const all = [...updated.values()];
    notify({
      key: updatedKey(hostKey),
      ongoing: true,
      tier: 'info',
      // Words read when the card is drawn (NoticeText): it stays up across a language switch.
      title: () => all.length === 1
        ? translateSessionMessage('apps.autoUpdatedOne', { name: nameOf(all[0]!.id), version: all[0]!.version })
        : translateSessionMessage('apps.autoUpdatedMany', { count: all.length, names: new Intl.ListFormat(apps?.locale, { type: 'conjunction' }).format(all.map((update) => nameOf(update.id))) }),
    });
  }
  for (const { id, from, version } of pass.asks) {
    asking.set(id, version);
    // One card per version: a newer version asks again even if the person closed the older one (lib/notices remembers).
    notify({
      key: asksKey(id, version),
      ongoing: true,
      tier: 'warning',
      title: () => translateSessionMessage('apps.autoUpdateAsks', { name: nameOf(id), version, from }),
      action: { label: () => translateSessionMessage('apps.autoUpdateAsksAction'), onClick: () => void openAppPage(id) },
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
        dismissNotice(asksKey(id, version));
      }
    });
  }
}
