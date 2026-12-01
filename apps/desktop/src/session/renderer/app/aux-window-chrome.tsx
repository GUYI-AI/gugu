import { readRendererPlatform } from '@/lib/window-chrome';
import { AUX_WINDOW_TRAFFIC_LIGHTS_PX } from './screen-block-context';

/*
 * The chrome of a window of its own (aux-window-host.tsx): the room its tab strip leaves for the traffic lights. Kept
 * apart from the host so what the host draws into a window (window-tab-pane, session-main-column) can carry the same
 * chrome without importing the host.
 */

/** mac 上窗的页签条左端让开红绿灯;别的平台标题栏是系统自己那一行,页签条不用让。 */
export const auxLeadingReserve = (): number => (readRendererPlatform() === 'mac' ? AUX_WINDOW_TRAFFIC_LIGHTS_PX : 0);
