/**
 * 查看面板里的双指缩放(#6456):**只缩放内容本身,不缩放界面**(#669 定过)。
 *
 * Chromium 把 mac 触控板的捏合交给页面时,是一串**带 `ctrlKey` 的 wheel 事件**(张开 = `deltaY < 0`
 * = 放大);普通双指滑动不带 `ctrlKey`,照常滚动。Electron 默认关掉了浏览器自己的捏合缩放
 * (visual zoom),而主窗口不能整体打开 —— 那会连界面一起缩放。所以要缩放的内容(图片、PDF、
 * 网页预览)各自接这串事件,换算统一在这里;浏览器面板的 `<webview>` 是独立客体,直接开它自己的
 * 原生捏合(`BROWSER_PINCH_MAX_LEVEL`)。
 *
 * 这个文件会被主进程(经 `preview-link-script.ts`)引到,❌ 只放纯函数和常量,不碰 DOM / React。
 */

/** 每单位 `deltaY` 缩放多少:一次捏合的 deltaY 通常是几到几十,指数换算让张开和合拢对称。 */
const PINCH_ZOOM_SENSITIVITY = 0.01;

/** 网页预览与 PDF 的缩放范围(相对于默认排版)。 */
export const DOCUMENT_MIN_ZOOM = 0.5;
export const DOCUMENT_MAX_ZOOM = 4;

/** 浏览器面板 `<webview>` 原生捏合的上限(Electron `setVisualZoomLevelLimits` 的 maximumLevel)。 */
export const BROWSER_PINCH_MAX_LEVEL = 3;

export function isPinchWheel(event: { ctrlKey: boolean }): boolean {
  return event.ctrlKey;
}

export function clampZoom(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 一个事件最多缩一步(和 Cmd± 同一个 1.2×):Windows 鼠标滚轮一格 deltaY 约 100~120,不封顶就是 3×。触控板捏合每个事件只有几,不受影响。 */
const MAX_PINCH_DELTA = Math.log(1.2) / PINCH_ZOOM_SENSITIVITY;

/** 一步捏合之后的缩放:按手势等比放大或缩小,落在 [min, max] 里。 */
export function pinchZoom(current: number, deltaY: number, min: number, max: number): number {
  return clampZoom(current * Math.exp(-clampZoom(deltaY, -MAX_PINCH_DELTA, MAX_PINCH_DELTA) * PINCH_ZOOM_SENSITIVITY), min, max);
}

