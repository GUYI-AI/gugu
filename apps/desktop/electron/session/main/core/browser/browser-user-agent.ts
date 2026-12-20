// Sites (notably Google sign-in) block embedded Chromium views by detecting the
// `Electron/x.y` and app-name tokens Chromium appends to the default user agent.
// Electron drops spaces from the app name in that token (GetApplicationUserAgent,
// shell/common/application_info.cc), so 「咕咕 Beta」 appears as `咕咕Beta/…` (#7270).
export function stripEmbeddedBrowserTokens(userAgent: string, appName: string): string {
  const escapedAppName = appName.replace(/ /g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return userAgent
    .replace(new RegExp(`\\s${escapedAppName}/\\S+`, 'i'), '')
    .replace(/\sElectron\/\S+/i, '')
    .trim();
}

const GOOGLE_AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com']);

export function isGoogleAuthUrl(url: string): boolean {
  try {
    return GOOGLE_AUTH_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}
