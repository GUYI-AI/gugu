/**
 * 咕咕自己开的子窗口(spec session-page「一屏几块」:一整块、一个 App 单独成窗):`window.open('about:blank', 名字)`
 * 的名字带这个前缀,主进程认这个前缀放行、配窗口外观;别的 window.open 照旧交给系统浏览器。
 */
export const AUX_WINDOW_NAME_PREFIX = 'gugu-aux:';

/**
 * 一扇咕咕子窗口建出来是藏着的(`show: false`),界面画进去、首帧有了内容才由主窗界面经这条通道请主进程露出来 ——
 * ❌ 先露一扇空白窗再等内容(Mac 约 100 ms、Windows 约 630 ms 的白窗,轻窗基线 12-02)。参数是那扇窗的名字。
 * 契约见 electron/aux-window.ts 的 registerAuxWindowShow。
 */
export const AUX_WINDOW_SHOW = 'aux-window:show';

/**
 * 收一扇咕咕子窗口之前先让它从屏上消失(不透明度归零再藏起,❌ 系统的关窗淡出),主窗界面等这条回来才拆窗里的东西 ——
 * ❌ 先拆后关:拆掉的那几帧露出一扇白窗(关窗基线 12-02:Mac 白约 166 ms 再淡出约 50 ms)。参数是那扇窗的名字。
 */
export const AUX_WINDOW_HIDE = 'aux-window:hide';

/** Focus an existing native child by its name; an empty name addresses its owning main window. */
export const AUX_WINDOW_FOCUS = 'aux-window:focus';

/** 构建角标也要浮在原生网页视图之上,不参与宿主文档里的网页遮挡判定。 */
export const BUILD_TAG_WINDOW_NAME = `${AUX_WINDOW_NAME_PREFIX}build-tag`;

/**
 * 每次开角标那层都换一个名字:界面整页重载后再开时 ❌ 撞上旧的同名那层 —— Chromium 会直接把旧的交回来
 * (不经过主进程),旧内容还在里面。
 */
export function buildTagWindowName(): string {
  return `${BUILD_TAG_WINDOW_NAME}:${crypto.randomUUID()}`;
}

export function isBuildTagWindowName(frameName: string): boolean {
  return frameName.startsWith(`${BUILD_TAG_WINDOW_NAME}:`);
}

/**
 * 宿主自己画、却必须浮在原生网页视图之上的浮层(内容右键菜单)画进的那一层:一扇窗一层,名字同角标一样每次新开都换。
 * 契约见 electron/host-layer.ts。
 */
export const HOST_LAYER_WINDOW_NAME = `${AUX_WINDOW_NAME_PREFIX}host-layer`;

export function hostLayerWindowName(): string {
  return `${HOST_LAYER_WINDOW_NAME}:${crypto.randomUUID()}`;
}

/** The host renderer shows or hides its window's layer (invoke with a boolean). */
export const HOST_LAYER_SHOW = 'host-layer:show';

export function isHostLayerWindowName(frameName: string): boolean {
  return frameName.startsWith(`${HOST_LAYER_WINDOW_NAME}:`);
}

/**
 * The bar at the bottom of a browser page an Agent was lent (who is operating it, and a pause/continue request to that
 * Agent). The page is a native view drawn above the window's UI, so the bar is a layer of the window sized to the bar
 * (electron/foundation/window-layers.ts). Every open gets a fresh name ending in the page's browserId: a reloaded UI never
 * gets the old layer back, and closing by name never closes the layer opened right after it.
 */
export const AGENT_BADGE_WINDOW_NAME_PREFIX = 'gugu-agent-badge:';

export function agentBadgeWindowName(browserId: string): string {
  return `${AGENT_BADGE_WINDOW_NAME_PREFIX}${crypto.randomUUID()}:${browserId}`;
}

export function agentBadgeOfFrame(frameName: string): { browserId: string } | null {
  if (!frameName.startsWith(AGENT_BADGE_WINDOW_NAME_PREFIX)) return null;
  const match = /^[^:]+:(.+)$/.exec(frameName.slice(AGENT_BADGE_WINDOW_NAME_PREFIX.length));
  return match ? { browserId: match[1] } : null;
}

export function isAuxWindowRequest(url: string, frameName: string): boolean {
  return (url === 'about:blank' || url === '') && frameName.startsWith(AUX_WINDOW_NAME_PREFIX);
}

