import { notify } from '@/lib/notices';
import { events } from '@renderer/lib/ipc';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { browserDownloadFailedChannel } from '@shared/events/browserEvents';

/** Notices the browser's main process raises outside any one tab: a failed download. Returns the unsubscribe. */
export function listenForBrowserNotices(): () => void {
  return events.on(browserDownloadFailedChannel, ({ filename }) => {
    notify({ title: translateSessionMessage('browser.download.failedTitle', { filename }), tier: 'error' });
  });
}
