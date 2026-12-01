import { ArrowLeft } from '@/lib/icons';
import { readRendererPlatform } from '@/lib/window-chrome';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { AUX_WINDOW_TRAFFIC_LIGHTS_PX } from './screen-block-context';
import { putBackFromWindow } from './screen-layout-actions';

/*
 * The chrome of a window of its own (aux-window-host.tsx): its put-back button and the room its tab strip leaves for the
 * traffic lights. Kept apart from the host so what the host draws into a window (window-tab-pane, session-main-column)
 * can carry the same chrome without importing the host.
 */

/** 窗里那枚「放回咕咕」:回到主窗这屏(照原型窗口标题栏上那颗)。 */
export function PutBackButton({ windowId }: { windowId: string }) {
  const { translate } = useSessionMessages();
  const label = translate('screen.putBack');
  return (
    <button
      type="button"
      title={label}
      data-put-back=""
      className="flex h-6 items-center gap-1 rounded-md px-2 text-xs text-foreground-muted hover:bg-row-hover hover:text-foreground"
      onClick={() => putBackFromWindow(windowId)}
    >
      <ArrowLeft className="size-3.5" />
      {label}
    </button>
  );
}

/** mac 上窗的页签条左端让开红绿灯;别的平台标题栏是系统自己那一行,页签条不用让。 */
export const auxLeadingReserve = (): number => (readRendererPlatform() === 'mac' ? AUX_WINDOW_TRAFFIC_LIGHTS_PX : 0);
