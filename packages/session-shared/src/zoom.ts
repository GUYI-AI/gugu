/**
 * zoom — the one definition of "zoom what is looked at": the keys and commands, and how a pinch becomes a ratio.
 * The window menu, file previews, the image viewer and its annotate editor, an App page and an enlarged html-render
 * page all read it.
 *
 * Chromium hands a trackpad pinch to the page as `wheel` events with `ctrlKey` (spread = `deltaY < 0` = zoom in); a
 * plain two-finger slide has no `ctrlKey`. Electron turns its own visual zoom off and the main window cannot turn it
 * on (the whole interface would scale), so what should zoom takes these events itself (#6456, #669).
 *
 * The main process and scripts injected into pages import this: pure functions and constants only, no DOM / React.
 */

export type ZoomCommand = 'zoomIn' | 'zoomOut' | 'resetZoom';

/** The `KeyboardEvent.key`s that, with Ctrl / ⌘, mean each command. `=` is `+` without Shift. */
export const ZOOM_KEYS: Readonly<Record<ZoomCommand, readonly string[]>> = { zoomIn: ['+', '='], zoomOut: ['-'], resetZoom: ['0'] };

/**
 * The same keys as the application menu's accelerators, which name physical keys: `Plus` is only the shifted `=` key,
 * so the unshifted one and the number pad are bound on their own.
 */
export const ZOOM_ACCELERATORS: Readonly<Record<ZoomCommand, readonly [string, ...string[]]>> = {
  zoomIn: ['CmdOrCtrl+Plus', 'CmdOrCtrl+=', 'CmdOrCtrl+numadd'],
  zoomOut: ['CmdOrCtrl+-', 'CmdOrCtrl+numsub'],
  resetZoom: ['CmdOrCtrl+0', 'CmdOrCtrl+num0'],
};

export const isZoomCommand = (command: unknown): command is ZoomCommand =>
  command === 'zoomIn' || command === 'zoomOut' || command === 'resetZoom';

export function zoomCommandForKey(key: string): ZoomCommand | undefined {
  return (Object.keys(ZOOM_KEYS) as ZoomCommand[]).find((command) => ZOOM_KEYS[command].includes(key));
}

/** One key, button or menu step from `current` (1 = actual size). */
export function zoomForCommand(current: number, command: ZoomCommand): number {
  return command === 'resetZoom' ? 1 : current * (command === 'zoomIn' ? 1.2 : 1 / 1.2);
}

/** A view that takes zoom commands carries this attribute; the window menu sends them to the focused one as this event. */
export const ZOOM_TARGET_ATTRIBUTE = 'data-file-content-zoom';
export const ZOOM_TARGET_EVENT = 'gugu:file-content-zoom';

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

