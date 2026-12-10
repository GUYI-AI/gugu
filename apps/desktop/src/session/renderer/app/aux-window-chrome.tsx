import { TRAFFIC_LIGHT_POSITION } from '@shared/window-chrome-native';
import { readRendererPlatform } from '@/lib/window-chrome';
import { AUX_WINDOW_TRAFFIC_LIGHTS_PX } from './screen-block-context';

/*
 * The chrome of a window of its own (aux-window-host.tsx): the room its tab strip leaves for the traffic lights. Kept
 * apart from the host so what the host draws into a window (window-tab-pane, session-main-column) can carry the same
 * chrome without importing the host.
 */

/** mac 上窗的页签条左端让开红绿灯;别的平台标题栏是系统自己那一行,页签条不用让。 */
export const auxLeadingReserve = (): number => (readRendererPlatform() === 'mac' ? AUX_WINDOW_TRAFFIC_LIGHTS_PX : 0);

const CLOSE_DOT_DIAMETER_PX = 12;
const SIDEBAR_RESTORE_GAP_PX = 10;

/** Restore a Mac group window's folded list under its native close dot; other windows keep the title-row slot. */
export function auxSidebarRestorePosition(groupWindow: boolean) {
  if (!groupWindow || readRendererPlatform() !== 'mac') return { left: auxLeadingReserve() };
  return {
    left: TRAFFIC_LIGHT_POSITION.x + CLOSE_DOT_DIAMETER_PX / 2,
    top: TRAFFIC_LIGHT_POSITION.y + CLOSE_DOT_DIAMETER_PX + SIDEBAR_RESTORE_GAP_PX,
    translate: '-50%',
  };
}
