import { forgetSessionOnScreen } from '@renderer/app/screen-layout-actions';
import { appState } from '@renderer/lib/stores/app-state';

/**
 * 一项 task 从会话列表里消失之后(删除 / 归档),不能把人留在它的视图上。删除留下的是一块谁也点不到
 * 的空白;归档更糟 —— 归档后的 task 停在 unprovisioned/idle,而自动 provision 明确跳过归档任务
 * (`view.tsx`),于是任务视图永远画着「正在准备文件…」的转圈,没有尽头(owner 2026-09-06 实机:
 * 侧栏归档掉当前打开的那条会话,右边就此转到天荒地老)。路由守卫只在下一次导航时才跑,救不了原地不动
 * 的这一次,所以让人离开是动作自己的责任。
 *
 * 只在**当前正看着这项 task** 时才动:侧栏归档的可能是别人那一行,那时把人从手上的任务里踢走才是 bug。
 *
 * 退到新建任务页:没有项目主页可退(路由守卫同一处,session-view-guard)。
 */
export function leaveSessionView(sessionId: string): void {
  // 摆在屏上某一块里(spec session-page「一屏几块」):那块收掉。屏上还有别的块,导航已跟到那块,下面就不用走;
  // 它是唯一一块,才照旧离开会话页。
  forgetSessionOnScreen(sessionId);
  const nav = appState.navigation;
  const current = nav.viewParamsStore['session'] as { sessionId?: string } | undefined;
  if (nav.currentViewId !== 'session' || current?.sessionId !== sessionId) return;
  nav.navigate('new-session');
}
