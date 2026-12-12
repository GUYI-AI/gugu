import { decideWindowOpen, windowOpenDisposition } from './browser-window-open';
import type { WindowClaim } from './session-window-pause';

/** The page as these host features see it (what `PageTarget` offers a desktop tab). */
export type FeaturePage = {
  on(event: 'window-open' | 'file-chooser' | 'did-fail-load' | 'closed-by-page' | 'page-favicon-updated', listener: (...args: unknown[]) => void): unknown;
  reportNewWindows(): Promise<void>;
  /** A Gugu tab will show a window Chrome created for this page: it may start loading. */
  keepWindow(popup: string, login: boolean): Promise<WindowClaim>;
  windowHandedOff?(popup: string): void;
  /** No Gugu tab will show a window Chrome created for this page: it is closed, if possible before it asks for its address. */
  closeWindow(popup: string): Promise<void>;
  /** This page is itself a window another page opened. */
  readonly adoptedWindow?: boolean;
  announceFavicons(): Promise<void>;
  interceptFileChoosers(): Promise<void>;
  setFileInputFiles(backendNodeId: number, files: string[]): Promise<void>;
};

export type LoadFailure = { errorCode: number; errorDescription: string; validatedURL: string };

export type FeatureHost = {
  /** A new Gugu tab next to the one that opened it. `popup` names the window Chrome already created for it, which the tab shows. */
  openInNewTab(url: string, popup?: string): void | Promise<void>;
  openLoginWindow(url: string, popup?: string): void | Promise<void>;
  /** The files the person picks for an `<input type=file>`; `null` when they cancel. */
  chooseFiles(options: { multiple: boolean }): Promise<string[] | null>;
  /** The page this tab shows closed itself (window.close()): the tab goes with it. */
  closeTab(): void;
  faviconsUpdated(favicons: string[]): void;
  loadFailed(failure: LoadFailure): void;
  report(message: string, error: unknown): void;
};

/**
 * What the built-in browser does for a page in the Gugu window, on a page that lives in a headless Chrome where nothing happens
 * unless Gugu does it: a window the page opens becomes a Gugu tab by the built-in browser's rule (a sign-in window is adopted so it keeps
 * `window.opener`; the page's own `window.close()` closes the tab), an `<input type=file>` asks the person for files over the Gugu
 * window, a main frame that failed to load is reported as Electron's did-fail-load so Gugu's own "can't open" page covers it, and
 * the page's icon is shown in the tab.
 */
export async function wireStandalonePageFeatures(page: FeaturePage, host: FeatureHost): Promise<void> {
  page.on('window-open', (...args: unknown[]) => {
    const { url, popup, features } = args[0] as { url?: unknown; popup?: unknown; features?: string[] };
    if (typeof url !== 'string') return;
    // The built-in browser's rule, not another one: a sign-in address gets a window of its own, any other web address a tab.
    const decision = decideWindowOpen({ url, disposition: windowOpenDisposition(features), fromPopup: page.adoptedWindow === true });
    const window = typeof popup === 'string' ? popup : undefined;
    void (async () => {
      if (decision === 'deny') {
        if (window) await page.closeWindow(window);
        return;
      }
      // A claimed Chrome target stays in this process and is not navigated again.
      if (window && await page.keepWindow(window, decision === 'window') !== 'kept') return;
      if (decision === 'window') await host.openLoginWindow(url, window);
      else await host.openInNewTab(url, window);
      if (window) page.windowHandedOff?.(window);
    })().catch(error => host.report('Standalone browser could not open a window of a page', error));
  });

  page.on('closed-by-page', () => host.closeTab());
  page.on('page-favicon-updated', (...args: unknown[]) => host.faviconsUpdated((args[0] as { favicons: string[] }).favicons));

  page.on('file-chooser', (...args: unknown[]) => {
    const { multiple, backendNodeId } = args[0] as { multiple: boolean; backendNodeId: number };
    void (async () => {
      const files = await host.chooseFiles({ multiple });
      if (!files?.length) return;
      await page.setFileInputFiles(backendNodeId, files);
    })().catch(error => host.report('Standalone browser file chooser failed', error));
  });

  page.on('did-fail-load', (...args: unknown[]) => host.loadFailed(args[0] as LoadFailure));

  await page.reportNewWindows().catch(error => host.report('Standalone browser could not hold new windows', error));
  void page.announceFavicons().catch(() => undefined);
  try {
    await page.interceptFileChoosers();
  } catch (error) {
    host.report('Standalone browser could not take over file choosers', error);
  }
}
