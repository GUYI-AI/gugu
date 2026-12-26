import type { AgentStatusView } from '@gugu/core/shared/agentStatus';
import { shouldNotify } from '@gugu/core/shared/ui/notificationModels';
import type { OpenTarget } from '@gugu/core/shared/ui/guguLink';
import { eq } from 'drizzle-orm';
import { app, type BrowserWindow } from 'electron';
import { getMainWindow } from '@main/app/window';
import { getPluginMetadata } from '@main/core/agents/plugin-registry';
import { appSettingsService } from '@main/core/settings/settings-service';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { sessionHostCopy } from '../host-copy';
import { sessionName } from '@main/core/sessions/session-name';

type NotificationTarget = Extract<OpenTarget, { kind: 'session' }>;
/** Boot hands these in (boot-services.ts): the window side imports the code that raises a banner, so not the reverse. */
type NotificationPorts = {
  /** Shows the banner in the window of its account; true once the person clicks it and the window is in front. */
  bannerClicked(banner: { title: string; body: string; silent: boolean }): Promise<boolean>;
  open(target: NotificationTarget): Promise<unknown>;
};
let ports: NotificationPorts | undefined;

export function setAgentNotificationPorts(next: NotificationPorts | undefined): void {
  ports = next;
}

export function focusAppFromNotification(): BrowserWindow | null {
  const win = getMainWindow();
  if (!win || win.isDestroyed()) return null;

  if (win.isMinimized()) win.restore();
  win.show();

  if (process.platform === 'darwin') {
    app.focus({ steal: true });
  } else {
    app.focus();
  }

  win.focus();
  return win;
}

/**
 * @@@5301 正文跟宿主语言走。这两句从前是写死的英文 —— 中文用户在会话页收到的横幅是英文的,
 * 而同一个 app 里聊天那条链(main.ts)一直是中文的,同一台机上两种语言。
 * 文案由宿主注入,❌ 别改回 import 宿主的语言 store(它有模块级状态,跨界只会拿到复制品)。
 */
function getNotificationBody(reading: AgentStatusView): string {
  const answering = reading.detail === 'question' || reading.detail === 'plan';
  return sessionHostCopy().agentNotifications[answering ? 'needsAnswer' : 'needsApproval'];
}

async function getSessionLabel(sessionId: string): Promise<{ title: string | null; provider: string | null }> {
  const rows = await db.select({ id: sessions.id, config: sessions.config, provider: sessions.provider })
    .from(sessions).where(eq(sessions.id, sessionId)).limit(1);
  const row = rows.at(0);
  return { title: row ? sessionName(row) : null, provider: row?.provider ?? null };
}

/**
 * 该不该发只看前后两份读数(shouldNotify:停下来等你批准 / 回答才叫人,做完、出错这类纯状态变化不叫),
 * ❌ 不按原始事件类型、❌ 不按读数从哪条路来(终端 hook、ACP、宿主自己的等待都是同一份读数) ——
 * 被自动批准的 permission_prompt 不会把读数推到 needs_user,也就不叫人。
 */
export async function maybeShowNotification(
  session: { sessionId: string; projectId: string },
  previous: AgentStatusView | null,
  next: AgentStatusView,
): Promise<void> {
  try {
    const { enabled, sound } = await appSettingsService.get('notifications');
    // @@@5301 ❌ 这里**不看窗口聚焦**(onScreen 恒为 false)。焦点只说明这个窗口在最前面,不说明人在电脑前 ——
    // 拿它当「用户已经看见了」的证据,结果就是人离开时该响的不响(owner 2026-09-09 定)。
    // 要不要打扰由用户自己的显式选择决定:通知总开关；声音只跟横幅。
    if (!shouldNotify({ kind: 'agent', previous, next }, { enabled, onScreen: false })) return;

    const body = getNotificationBody(next);

    const label = await getSessionLabel(session.sessionId);
    const providerName = label.provider ? getPluginMetadata(label.provider).name : 'Agent';
    const title = label.title ? `${providerName} — ${label.title}` : providerName;

    // The window shows it, wherever the session runs; it is in front by the time a click is told.
    if (await ports!.bannerClicked({ title, body, silent: !sound })) {
      void ports!.open({ kind: 'session', sessionId: session.sessionId, projectId: session.projectId });
    }
  } catch (error) {
    log.warn('notification: the agent notification was not shown, or its click was lost', { sessionId: session.sessionId, error: String(error) });
  }
}

