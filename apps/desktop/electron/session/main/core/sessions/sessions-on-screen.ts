// 本机渲染层上报可见会话，供闲置回收避开正在查看的窗口和页签；远端查看另按订阅算。
let onScreen: ReadonlySet<string> = new Set();
let lastView: string | null = null;

// #6387 离页后闲置回收仍保留上次会话；App 的链接和通知自行指定目标。
export function rememberSessionOnScreen(sessionId: string): void { lastView = sessionId; }

export function setSessionsOnScreen(sessionIds: readonly string[]): void {
  onScreen = new Set(sessionIds);
}

export function sessionOnScreen(sessionId: string): boolean {
  return onScreen.has(sessionId) || lastView === sessionId;
}
