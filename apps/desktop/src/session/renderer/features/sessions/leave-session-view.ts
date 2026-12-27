import { forgetSessionOnScreen, showGroupOnScreen } from '@renderer/app/screen-layout-actions';
import { chatOfEntry, screenLayout } from '@renderer/app/screen-layout';
import { appState } from '@renderer/lib/stores/app-state-ref';

/**
 * 一项 task 从会话列表里消失之后(删除 / 归档),不能把人留在它的视图上。删除留下的是一块谁也点不到
 * 的空白;归档更糟 —— 归档后的 task 停在 unprovisioned/idle,而自动 provision 明确跳过归档任务
 * (`view.tsx`),于是任务视图永远画着「正在准备文件…」的转圈,没有尽头(owner 2026-09-06 实机:
 * 侧栏归档掉当前打开的那条会话,右边就此转到天荒地老)。路由守卫只在下一次导航时才跑,救不了原地不动
 * 的这一次,所以由会话列表收到归档推送时调它(project-sessions-store,从哪里归档都走那一条)。它开在一个对话的屏里
 * (从群里点开的智能体)= 回到那个对话本身;否则回到「没选中」:同一条 `screen` 路由、屏空着,画的就是没选对话时那个空态
 * (ScreenFrame → ChatAreaEmpty)。创建失败的「返回」明确回新建页(`fallback`)。
 *
 * 只在**当前正看着这项 task** 时才动:侧栏归档的可能是别人那一行,那时把人从手上的任务里踢走才是 bug。
 */
export function leaveSessionView(sessionId: string, fallback: 'screen' | 'new-session' = 'screen'): void {
  // 摆在屏上某一块里(spec session-page「一屏几块」):那块收掉。屏上还有别的块,导航已跟到那块,下面就不用走;
  // 它是唯一一块,才照旧离开会话页。
  // 屏的入口要在收掉这块之前读:它是唯一一块时,收掉会连入口一起清空。
  const entryChat = chatOfEntry(screenLayout.currentEntry);
  forgetSessionOnScreen(sessionId);
  const nav = appState.navigation;
  const current = nav.viewParamsStore['session'] as { sessionId?: string } | undefined;
  if (current?.sessionId !== sessionId) return;
  const viewing = nav.currentViewId === 'session';
  // 「上次停在哪条会话」也不能再是它:屏空了要摆回上一条时(refillScreen)读的就是这一格,留着它就把一块空白摆回来。
  nav.forgetViewParams('session');
  if (!viewing) return;
  if (entryChat) showGroupOnScreen(entryChat, false, undefined, 'navigateTransient');
  else nav.navigate(fallback);
}
