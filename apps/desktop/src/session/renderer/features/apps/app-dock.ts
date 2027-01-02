import type { LinkPlace } from '@gugu/core/shared/ui/guguLink';
import { events, rpc } from '@renderer/lib/ipc';
import { appState } from '@renderer/lib/stores/app-state';
import { log } from '@renderer/utils/logger';
import { appsQuitChangedChannel } from '@shared/extensions/marketEvents';
import { appViewStore } from './app-view-store';
import { fetchInstalledApps, installedApps, LOCAL_HOST, peekInstalledApps, writeInstalled, type InstalledApps } from './installed-apps';
import { openInWindow, returnToScreen, revealAppBlock, takeAppOffScreen } from '@renderer/app/screen-layout-actions';
import { appPlacementStore } from './app-placement-store';

/** The rail's dock: pinning, taking off and reordering are one write of the whole list. */
async function setDock(ids: readonly string[]): Promise<void> {
  await writeInstalled(LOCAL_HOST, (list) => ({ ...list, dock: [...ids] }), async () => {
    const result = await rpc.extensions.setDock({ ids: [...ids] });
    if (!result.success || !result.data) throw new Error(result.error ?? 'the dock was not changed');
    return result.data.dock;
  }, (dock) => (list) => ({ ...list, dock }));
}

/** A pin is a click on a drawn rail, so the list is known. */
function dockNow(): string[] {
  const apps = peekInstalledApps(LOCAL_HOST);
  if (!apps) throw new Error('what is installed is not known yet');
  return apps.dock;
}

export const pinToDock = (appId: string) =>
  setDock([...dockNow().filter((id) => id !== appId), appId]);

/** These first, in this order; what else stands there stays after them. One that only opens files has no place there. */
export async function pinFirst(ids: readonly string[]): Promise<void> {
  const apps = await fetchInstalledApps(LOCAL_HOST);
  const first = ids.filter((id) => apps.allTabContributions.some((entry) => entry.extensionId === id && !entry.forFiles));
  await setDock([...first, ...apps.dock.filter((id) => !first.includes(id))]);
}

export const unpinFromDock = (appId: string) =>
  setDock(dockNow().filter((id) => id !== appId));

/**
 * Whether an App is running now — the dot beside its icon on the rail, as the macOS dock marks a running app (#7050).
 * It runs while a page of it is alive: on screen, or kept hidden after it was looked at (extension-view-store keeps a few),
 * or one opened for a file. And while it is on, if it has a background: that one lives exactly as long as the App is on
 * (extension-background.ts) — so being on and declaring one IS its running, not a copy of main's state.
 */
export function appIsRunning(apps: InstalledApps, appId: string): boolean {
  if (apps.isEnabled(appId) && !apps.quit.includes(appId) && apps.manifestFor(appId)?.background?.entry) return true;
  const kinds = new Set<string>(apps.allTabContributions.filter((entry) => entry.extensionId === appId).map((entry) => entry.kind));
  return [...appViewStore.residentPages.values()].some((page) => kinds.has(page.kind));
}

/**
 * 点左栏一个 App 的图标(或右键「App」里的一行、它右键的「打开」)= **去它现在在的地方**:摆在某条会话里就去那条会话、
 * 把它那一枚翻到前面;哪都没摆着才整页打开(behavior tab-extensions「一个 App 只有一份、放在哪就在哪」,#7052)。
 */
export function openApp(appId: string, tab?: string): LinkPlace | 'own' {
  const apps = peekInstalledApps(LOCAL_HOST);
  const main = !apps ? null : tab ? apps.allTabContributions.find((entry) => entry.extensionId === appId && entry.kind === `${appId}.${tab}`) ?? null : apps.mainTabOf(appId);
  // 它正自己占着一块(spec session-page「一屏几块」):去会话页、看那一块。
  if (main && revealAppBlock(main.kind)) return 'own';
  const placed = main ? appPlacementStore.of(main.kind) : undefined;
  const navigation = appState.navigation;
  if (!main || !placed) {
    navigation.navigate('app', { appId, ...(tab ? { tab } : {}) });
    return 'own';
  }
  navigation.navigate('session', { projectId: placed.projectId, sessionId: placed.sessionId });
  // 那条会话页可能还没在内存里:等它就绪再把那一枚翻到前面(和 agent 开一个 App 页签同一条路)。
  // 动态 import:那个模块拉着整套会话页 store,左栏不该一直背着它。
  void import('./open-session-tab').then(({ openHostRequestedAppInSessionWhenReady }) =>
    openHostRequestedAppInSessionWhenReady({
      ...placed,
      tabKind: main.kind,
      intent: 'navigate',
      reveal: true,
      onResult: (result) => {
        if (!result.success) log.warn('Could not bring an App forward where it is placed:', result.error);
      },
    })
  );
  return { session: placed.sessionId };
}

/**
 * 「在新窗口打开」(左栏右键、它整页右上角的 ⧉):这个 App 单独成窗(它原来在哪就从哪拿过来;已经在窗里 = 提到前面)。
 * 正看着它的整页 = 先回到它后面那一页(和「退出」同一处),❌ 留一张空的整页在主窗里。
 */
export function openAppInWindow(appId: string): void {
  const main = peekInstalledApps(LOCAL_HOST)?.mainTabOf(appId);
  if (!main) return;
  leaveAppPage(appId);
  openInWindow({ kind: 'app', tabKind: main.kind });
}

/** 正看着这个 App 的整页:回到消息工作区,与消息栏同一个恢复动作。 */
function leaveAppPage(appId: string): void {
  const navigation = appState.navigation;
  if (navigation.currentViewId !== 'app' || navigation.viewParamsStore.app?.appId !== appId) return;
  appState.history.step(() => returnToScreen());
}

/**
 * 「退出」(#7050,左栏右键,照 macOS 程序坞退出一个 App):它摆着的地方都收掉、后台也停下;App 仍启用、仍钉在左栏。
 * 再点它、或从「+」放进来,就从头开始 —— 主进程在它的页被要的那一刻撤销退出、拉起后台。
 *
 * 「摆着的地方」:它在某条会话里的那一枚(拿走它的摆放,那条会话自己就收掉,#7052)、它的整页
 * (正看着就回到任务)、群里开着它的那个页签(GroupTabContent 看到退出了自己关)。收完之后,藏着活的页一并销毁。
 */
export async function quitApp(appId: string): Promise<void> {
  const kinds = (await fetchInstalledApps(LOCAL_HOST)).allTabContributions.filter((entry) => entry.extensionId === appId);
  for (const { kind } of kinds) {
    appPlacementStore.take(kind);
    takeAppOffScreen(kind);
  }
  // Its page closes, and what was behind it shows: the tasks — the last one looked at, or the home of them (as 任务 does).
  leaveAppPage(appId);
  const result = await rpc.extensions.quit({ extensionId: appId });
  if (!result.success || !result.data) throw new Error(result.error ?? 'the App was not quit');
  const { quit } = result.data;
  installedApps.set([LOCAL_HOST], (list) => list && { ...list, quit });
  // The places above unmount on the next render; only then are its pages idle, and those go.
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  for (const { kind } of kinds) appViewStore.forgetIdle(kind);
}

/** Main says which Apps are quit whenever that changes — reopened from anywhere (a tab, a file, the rail) included. */
export function wireAppQuit(): () => void {
  return events.on(appsQuitChangedChannel, ({ quit }) => installedApps.set([LOCAL_HOST], (list) => list && { ...list, quit }));
}
