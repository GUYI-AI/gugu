import type { AppHostAction, AppHostActionOrigin, AppHostActionResult } from '@shared/extensions/host-actions';

/**
 * Host callbacks the bridge needs but must not implement itself.
 *
 * Renaming a tab, badging it, opening a browser tab and delivering a message
 * are all things the **host** does; the bridge only decides whether the ask is
 * allowed. Keeping them injected is what stops this module from reaching into
 * the tab store and the conversation store, and is why it stays unit-testable
 * without Electron.
 */
export interface AppBridgeHost {
  /**
   * Hands one allowed action to whoever draws it. Throws if it cannot be
   * delivered — a surface that asked for something and got silence would have
   * no way to tell "done" from "went nowhere".
   */
  deliver(
    origin: AppHostActionOrigin & { embedderId: number | null },
    action: AppHostAction
  ): Promise<AppHostActionResult>;
  /**
   * Host-side facts main cannot compute on its own (language, theme) plus the
   * window state it can (fullscreen), read together so one call answers「用户此刻
   * 看到的是什么样子」.
   */
  presentation(): {
    locale: string;
    themeMode: 'light' | 'dark';
    /** The person's color theme, when one is on (`ExtensionHostContext.themeColors`). */
    themeColors?: Readonly<Record<string, string>>;
    fullscreen: boolean;
    /**
     * Whether gugu's window is in the foreground.
     *
     * Sits with `fullscreen`, not with the renderer's report, for the reason
     * `ExtensionSurfaceMetrics` already states: it is a window fact main reads
     * directly, and a second reporter would mean one truth with two sources.
     */
    windowFocused: boolean;
  };
  /**
   * The signed-in account's own 咕咕号, for a person's page (`operator.guguNumber`): `undefined` while it is still being
   * looked up, `null` when the account has none or the lookup failed. A change is announced as a presentation change.
   */
  selfGuguNumber(): number | null | undefined;
}

let host: AppBridgeHost | null = null;

export function setAppBridgeHost(next: AppBridgeHost | null): void {
  host = next;
}

/** The same presentation facts every App context receives, also when no App page can be opened. */
export function appPresentation(): ReturnType<AppBridgeHost['presentation']> {
  return requireHost().presentation();
}

export function requireHost(): AppBridgeHost {
  if (!host) throw new Error('App bridge host is not installed');
  return host;
}
