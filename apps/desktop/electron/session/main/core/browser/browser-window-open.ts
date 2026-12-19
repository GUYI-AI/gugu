import { isSupportedBrowserNavigationUrl } from './browser-navigation';
import { isGoogleAuthUrl } from './browser-user-agent';

// A sign-in popup keeps its opener and may only open another sign-in popup.
// Ordinary web links keep the original Chrome target in a sibling tab.
export type WindowOpenDecision = 'window' | 'tab' | 'deny';

export function isExternalHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isAllowedAuthPopupUrl(url: string): boolean {
  if (isGoogleAuthUrl(url)) return true;
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== 'github.com') return false;
    return parsed.pathname === '/login' || parsed.pathname === '/login/oauth/authorize';
  } catch {
    return false;
  }
}

/**
 * `disposition` is Electron's: 'new-window' is a popup window (window.open with sizes or bars turned off), anything else a tab.
 * `fromPopup`: the page that opened it is itself a sign-in window, which may open another sign-in window and nothing else.
 */
export function decideWindowOpen(input: { url: string; disposition: string; fromPopup?: boolean }): WindowOpenDecision {
  if (!isSupportedBrowserNavigationUrl(input.url)) return 'deny';
  if (input.disposition === 'new-window' && isAllowedAuthPopupUrl(input.url)) return 'window';
  if (input.fromPopup) return 'deny';
  return isExternalHttpUrl(input.url) ? 'tab' : 'deny';
}

/**
 * Chrome's `Page.windowOpen` lists the window features that are on, with no word for popup or tab. A tab has every bar and
 * anything less is a popup window, which is what Electron calls 'new-window' (checked against Chrome 158: plain
 * `window.open(url)` and `target=_blank` list all four bars, sized / `popup` / bars-off windows do not).
 */
export function windowOpenDisposition(features: readonly string[] | undefined): 'new-window' | 'foreground-tab' {
  if (!features) return 'foreground-tab';
  return ['menubar', 'toolbar', 'status', 'scrollbars'].every(bar => features.includes(bar)) ? 'foreground-tab' : 'new-window';
}
