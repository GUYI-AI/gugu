import { notify } from '@/lib/notices';
import { events } from '@renderer/lib/ipc';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { browserDownloadFailedChannel, browserLoginMigrationChannel } from '@shared/events/browserEvents';

/** Notices the browser's main process raises outside any one tab: a failed download, and logins the first open of a
 * profile could not bring from the built-in browser (electron-login-migration). Returns the unsubscribe. */
export function listenForBrowserNotices(): () => void {
  const offDownload = events.on(browserDownloadFailedChannel, ({ filename }) => {
    notify({ title: translateSessionMessage('browser.download.failedTitle', { filename }), tier: 'error' });
  });
  const offMigration = events.on(browserLoginMigrationChannel, (report) => {
    notify(report.outcome === 'failed'
      ? {
          key: `browser-login-migration:${report.browserId}`,
          title: translateSessionMessage('browser.loginMigration.failedTitle'),
          description: translateSessionMessage('browser.loginMigration.failedDetail'),
          tier: 'error',
        }
      : {
          key: `browser-login-migration:${report.browserId}`,
          title: translateSessionMessage('browser.loginMigration.skippedTitle'),
          description: translateSessionMessage('browser.loginMigration.skippedDetail', { written: report.written, skipped: report.skipped }),
          tier: 'warning',
        });
  });
  return () => {
    offDownload();
    offMigration();
  };
}
