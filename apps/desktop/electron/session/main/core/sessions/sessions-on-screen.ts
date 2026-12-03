/**
 * 这台电脑此刻在屏上的会话(它自己的渲染层报来的,定义在 renderer/app/sessions-on-screen.ts):主窗那页、会话页上
 * 每一块、单独的窗、开在窗里的页签所属的会话。主进程看不见界面,只能由渲染层报;闲置回收据此不停人正看着的会话。
 * 别的桌面经设备连接报不进来(device-session-host.ts):那是它们的屏,它们看着的会话由订阅算(remote-pane watching)。
 */
let onScreen: ReadonlySet<string> = new Set();
let lastView: string | null = null;

/** #6387 Idle reclaim keeps the last reported session when the person leaves its page.
 * This never chooses an App's target: links and banners name where they open (真源原则 13).
 */
export function rememberSessionOnScreen(sessionId: string): void {
  lastView = sessionId;
}

export function setSessionsOnScreen(sessionIds: readonly string[]): void {
  onScreen = new Set(sessionIds);
}

export function sessionOnScreen(sessionId: string): boolean {
  return onScreen.has(sessionId) || lastView === sessionId;
}
