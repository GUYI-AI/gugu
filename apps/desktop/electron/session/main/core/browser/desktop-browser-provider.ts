import { hostDesktopBrowser } from './desktop-browser-host';

/**
 * The window's entry provides the desktop's browser procedures through this (sessionpage/host-api/desktop-browser.ts).
 * Its own module so the controller's import() is reached from the window's entry alone: desktop-browser-host.ts is
 * reached by the server too, and the server package carries every chunk its graph reaches (server-chunks.mts).
 */
export function provideDesktopBrowser(): void {
  hostDesktopBrowser(() => import('./browser-desktop-controller'));
}
