import { detectPlatform } from '@tanstack/react-hotkeys';
import { notify } from '@/lib/notices';
import { messageForUser } from '@/lib/userFacingError';
import { rendererLogger } from '@/lib/log';
import { rpc } from '@renderer/lib/ipc';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { fileBaseName } from '@renderer/features/sessions/stores/workspace-path';

/** 把这台电脑上的文件交给它自己的程序(默认应用、访达):附件卡、文件页签、消息里的文件链接共用这一份。 */
const log = rendererLogger('gugu-session');
const PLATFORM = detectPlatform();

/** 「在访达中显示」按平台换词:文件树、附件卡、下载提示、消息里的文件链接同一组文案。 */
export const REVEAL_LABEL_KEY =
  PLATFORM === 'mac' ? 'fileTree.revealFinder' : PLATFORM === 'windows' ? 'fileTree.revealExplorer' : 'fileTree.revealFileManager';

/** 在系统文件管理器里选中这台电脑上的一个文件(主进程 `shell.showItemInFolder`);失败是看得见的提示,❌ 不静默吞。 */
export async function revealPathWithFailureToast(filePath: string): Promise<void> {
  const result = await rpc.app.showItemInFolder(filePath).catch((error: unknown) => ({ success: false as const, error }));
  if (!result.success) {
    log.error({ err: result.error, filePath }, 'showItemInFolder failed');
    notify({ title: translateSessionMessage('fileTree.showFailed'), description: messageForUser(result.error), tier: 'error' });
  }
}

/**
 * 交给系统默认应用(openPath)并把失败变成用户看得见的提示,❌ 不静默吞。文件页签里「用系统默认程序打开」也走这一条(#7191)。
 * `workspace`:文件在这个工作区里时带上 —— 主进程据此也放行 home 外的工作区(外接盘、/opt…,#7191);不带就只认 home 里的路径。
 */
export async function openPathWithFailureToast(filePath: string, workspace?: { projectId: string; workspaceId: string }): Promise<void> {
  const result = await rpc.app.openPath(filePath, workspace).catch((error: unknown) => ({ success: false as const, error }));
  if (!result.success) {
    log.error({ err: result.error, filePath }, 'openPath failed');
    notify({ title: translateSessionMessage('sessionError.openFileFailed', { path: fileBaseName(filePath) }), description: messageForUser(result.error), tier: 'error' });
  }
}
