// 会话页里的「报障」只有一条出路:转达给壳,由壳打开它的问题反馈(与头像菜单那一个是同一个表单),带上是哪个会话、哪一轮。
import { findSessionShellPort, isSessionShellUnsupported } from '@renderer/lib/shell-port';
import { log } from '@renderer/utils/logger';
import type { FeedbackContext } from '../../../../shared/feedback-attachments';

export function openShellFeedback(context?: FeedbackContext): void {
  const shell = findSessionShellPort();
  if (!shell) return;
  void shell.openFeedback(context).catch((error: unknown) => {
    // 「这个形态的壳不提供」是已知状态,不是故障 —— 见 shell-port 的 SessionShellUnsupportedError。
    if (!isSessionShellUnsupported(error)) log.error('打开问题反馈失败', error);
  });
}
