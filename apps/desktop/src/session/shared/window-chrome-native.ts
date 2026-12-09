/**
 * 原生窗口外壳的常量 —— 主进程建窗时用。放 `@shared` 是因为它**两边都要**:
 * 渲染层那份(`src/lib/window-chrome.ts`)管的是网页内要让出多少;这份管的是系统在窗口上画什么。
 */

/** macOS 原生交通灯与窗口左边、上边留相同的距离。 */
export const TRAFFIC_LIGHT_POSITION = { x: 14, y: 14 } as const;

/** The native buttons share the centre of the 68pt sidebar rail. */
export const SIDEBAR_TRAFFIC_LIGHT_POSITION = { x: 4, y: 9 } as const;

export function sidebarTrafficLightPosition(progress: number) {
  const rail = SIDEBAR_TRAFFIC_LIGHT_POSITION;
  const open = TRAFFIC_LIGHT_POSITION;
  return { x: Math.round(rail.x + (open.x - rail.x) * progress), y: Math.round(rail.y + (open.y - rail.y) * progress) };
}
