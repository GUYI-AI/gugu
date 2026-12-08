/**
 * 原生窗口外壳的常量 —— 主进程建窗时用。放 `@shared` 是因为它**两边都要**:
 * 渲染层那份(`src/lib/window-chrome.ts`)管的是网页内要让出多少;这份管的是系统在窗口上画什么。
 */

/** macOS 原生交通灯与窗口左边、上边留相同的距离。 */
export const TRAFFIC_LIGHT_POSITION = { x: 14, y: 14 } as const;
