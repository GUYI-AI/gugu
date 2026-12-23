import type { browserDesktopController } from './browser-desktop-controller';

/**
 * @@@desktop-browser-host - Where the desktop's browser procedures (browser-desktop-controller.ts) come from. The window's
 * entry (window-entry.ts) hands over a loader (desktop-browser-provider.ts) before it loads main; the server's entry does not, so nothing the server
 * loads imports that controller, and the server package carries neither it nor the native LevelDB reader under it.
 * rpc.ts `hostRpcRouter` is the one place a host's router takes them.
 */
export type BrowserDesktopProcedures = typeof browserDesktopController;
type Loader = () => Promise<{ browserDesktopController: BrowserDesktopProcedures }>;

/** Every desktop procedure, by name: a procedure added to the controller does not compile without its row here. */
export const DESKTOP_BROWSER_PROCEDURES = {
  separateBrowserData: true, removeSeparateBrowserData: true, defaultBrowser: true, importDefaultBrowserCookies: true,
  importStatus: true, cancelImport: true,
  clearData: true, clearProfileStorage: true, clearBrowsingData: true,
} as const satisfies Record<keyof BrowserDesktopProcedures, true>;

let provided: BrowserDesktopProcedures | undefined;

/** The window entry: this host answers the desktop's browser procedures, loading them on first use. */
export function hostDesktopBrowser(load: Loader): void {
  if (provided) throw new Error('The desktop browser procedures are already provided');
  let loading: ReturnType<Loader> | undefined;
  const procedure = (name: keyof BrowserDesktopProcedures) => async (...args: unknown[]) => {
    const { browserDesktopController } = await (loading ??= load());
    return (browserDesktopController[name] as (...given: unknown[]) => unknown)(...args);
  };
  // Over IPC every procedure answers asynchronously, so a loading wrapper has the controller's shape to its callers.
  provided = Object.fromEntries(Object.keys(DESKTOP_BROWSER_PROCEDURES).map(name => [name, procedure(name as keyof BrowserDesktopProcedures)])) as unknown as BrowserDesktopProcedures;
}

/** `router` with the desktop's browser procedures added to its `browser` namespace when this host's entry provided them. */
export function withDesktopBrowser<Router extends { browser: object }>(router: Router): Router {
  return provided ? { ...router, browser: { ...router.browser, ...provided } } : router;
}
