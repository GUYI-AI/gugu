// An App's tab page is a view the main process places over its box (`[data-app-page]`, app-page-element). Chromium in
// these tests has no such view: the main process's side of the bridge is answered here.
export function appPageBridge(channel: string): { answer: unknown } | null {
  if (channel === 'extensions.mountPage') return { answer: { success: true, webContentsId: 1 } };
  if (channel === 'extensions.snapshotPage') return { answer: { dataUrl: null } };
  if (channel === 'extensions.layoutPage' || channel === 'extensions.pageCommand' || channel === 'extensions.setPageZoom' ||
    channel === 'extensions.releasePage' || channel === 'browser.focusHost') return { answer: undefined };
  return null;
}
