import { createContext, useContext } from 'react';
import { readRendererPlatform } from '@/lib/window-chrome';

/**
 * 一个会话页此刻摆在这屏的哪一块(spec session-page「一屏几块」)。会话页里要知道的只有这些:
 * 它是不是正看着的那块(document 级快捷键只给它)、屏上是不是不止一块。
 */
export type ScreenBlockPlace = {
  /** 不在任何一块里(没摆在屏上,或这个会话页不在主屏上)= null。 */
  blockId: string | null;
  focused: boolean;
  multi: boolean;
  /** 在单独的窗里:那扇窗的 id(页签条就是标题栏;回主窗 = 关掉这扇窗)。 */
  windowId?: string;
};

/** mac 上单独成窗时,页签条左端让开原生红绿灯的宽度(灯在 x=5 起,三颗约 52px,再留一点呼吸)。 */
export const AUX_WINDOW_TRAFFIC_LIGHTS_PX = 72;

/** mac 上窗的页签条左端让开红绿灯;别的平台标题栏是系统自己那一行,页签条不用让。 */
export const auxLeadingReserve = (): number => (readRendererPlatform() === 'mac' ? AUX_WINDOW_TRAFFIC_LIGHTS_PX : 0);

/** 默认 = 一屏只有它一块:它就是正看着的。 */
export const ScreenBlockContext = createContext<ScreenBlockPlace>({
  blockId: null,
  focused: true,
  multi: false,
});

export const useScreenBlock = (): ScreenBlockPlace => useContext(ScreenBlockContext);
