import { mkdir } from 'node:fs/promises';
import { legacySessionHomeDir, migrateLegacySessionHome, sessionHomeDir } from '@main/core/app/session-home-dir';
import { homedir } from 'node:os';
import { ensureWorkFolder } from './work-folder';
import { prepareExample } from './example-folder';
import type { ExampleId } from '@shared/core/app/first-screen';
import type { SupportedLocale } from '@gugu/session-shared/format';
import { log } from '@main/lib/logger';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { isValidOpenInAppId, type OpenInAppId } from '@shared/openInApps';
import { resolveWorkspace } from '../projects/utils';
import { fileHandlers, openFileWith } from './file-handlers';
import { appService, PathNotOnThisComputer } from './service';

export const appController = createRPCController({
  openExternal: async (url: string) => {
    try {
      await appService.openExternal(url);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  openFileAccessSettings: async () => {
    try {
      await appService.openFileAccessSettings();
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  /** `workspace`:这个文件属于哪个工作区 —— 给了就也放行那个工作区里的路径(它可能在 home 外,#7191)。 */
  openPath: async (path: string, workspace?: { projectId: string; workspaceId: string }) => {
    try {
      const workspaceRoot = workspace
        ? (await resolveWorkspace(workspace.projectId, workspace.workspaceId))?.path
        : undefined;
      // 说了是哪个工作区却找不到 → 报出来,❌ 悄悄退回只认 home。
      if (workspace && !workspaceRoot) throw new Error(`Workspace is not open: ${workspace.workspaceId}`);
      await appService.openPath(path, workspaceRoot);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  showItemInFolder: async (path: string) => {
    try {
      await appService.showItemInFolder(path);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  /** 消息里那枚缩略图的字节:按绝对路径读一张图,走 home jail(#5269)。 */
  readUserImageDataUrl: async (path: string) => {
    try {
      const result = await appService.readUserImageDataUrl(path);
      return { success: true as const, ...result };
    } catch (error) {
      return {
        success: false as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },
  clipboardWriteText: async (text: string) => {
    await appService.clipboardWriteText(text);
    return { success: true };
  },
  showTerminalContextMenu: async (args: {
    requestId: string;
    selectionText?: string | null;
    linkText?: string | null;
    x: number;
    y: number;
  }) => {
    try {
      appService.showTerminalContextMenu(args);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  quit: () => {
    try {
      appService.quit();
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  openIn: async (args: { app: OpenInAppId; path: string }) => {
    try {
      await appService.openIn(args);
      return { success: true as const };
    } catch (error) {
      // `missing`: the path is not on this computer — the renderer says that, not the system's words.
      return { success: false as const, error: error instanceof Error ? error.message : String(error), missing: error instanceof PathNotOnThisComputer };
    }
  },
  fileHandlers: (args: { path: string }) => fileHandlers(args.path).catch((error: unknown) => {
    log.warn('[fileHandlers] the system could not list programs for a file', { error: error instanceof Error ? error.message : String(error) });
    throw error;
  }),
  openFileWith: async (args: { path: string; handler: string }) => {
    try {
      await openFileWith(args);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  checkInstalledApps: () => appService.checkInstalledApps(),
  openInMenu: () => appService.openInMenu(),
  rememberOpenIn: async (app: OpenInAppId) => {
    if (!isValidOpenInAppId(app)) throw new Error('Unknown Open in program');
    await appService.rememberOpenIn(app);
  },
  listInstalledFonts: async (args?: { refresh?: boolean }) => {
    const { fonts, cached, error } = await appService.listInstalledFonts(args?.refresh);
    return { success: !error, fonts, cached, ...(error ? { error } : {}) };
  },
  openSelectDirectoryDialog: (args: { title: string; message: string; defaultPath?: string }) =>
    appService.openSelectDirectoryDialog(args),
  askSavePath: (args: { title?: string; defaultPath: string }) => appService.askSavePath(args),
  saveTextFile: async (args: { title: string; defaultPath: string; content: string }) => {
    try {
      return { success: true as const, path: await appService.saveTextFile(args) };
    } catch (error) {
      return {
        success: false as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },
  minimizeWindow: () => {
    appService.minimizeWindow();
    return { success: true };
  },
  toggleMaximizeWindow: () => {
    appService.toggleMaximizeWindow();
    return { success: true };
  },
  closeWindow: () => {
    appService.closeWindow();
    return { success: true };
  },
  isWindowMaximized: () => appService.isWindowMaximized(),
  getAppVersion: () => appService.getCachedAppVersion(),
  /** 宿主机的家目录(应用内目录浏览器的起点;网页版本机项目用)。 */
  getHomeDirectory: (): string => homedir(),
  getElectronVersion: () => process.versions.electron,
  getPlatform: () => process.platform,
  /** The folder an agent works in when the person chose none (`work-folder.ts`), made when it is not there yet. */
  ensureWorkFolder: () => ensureWorkFolder(homedir()),
  /** A first-screen example's own folder under it, with its data (`example-folder.ts`). */
  prepareExample: (id: ExampleId, locale: SupportedLocale) => prepareExample(homedir(), id, locale),
  // The task composer may be used before the user has opened a repository. Keep
  // its internal execution context in app-owned storage rather than mutating the
  // user's home directory or inventing a visible project selection.
  getSessionHomeDir: async () => {
    const path = sessionHomeDir();
    // 旧装法的 task-home 在 `%APPDATA%\咕咕\task-home`(非 ASCII),而那个路径一旦被咕咕
    // 拿去当 cwd 发信任,codex 会把它写进用户全局 config.toml 并在自己的 GBK↔UTF-8 往返里写坏
    // ——详见 session-home-dir.ts。搬一次家就把触发源拿掉;失败不静默:记日志,路径照旧返回新位置,
    // 用户至少看得见「旧文件还在老地方」这条线索。
    try {
      const outcome = migrateLegacySessionHome(legacySessionHomeDir(), path);
      if (outcome === 'moved') {
        log.warn({ from: legacySessionHomeDir(), to: path }, 'task-home moved to an ASCII path');
      }
    } catch (error) {
      log.error(
        { from: legacySessionHomeDir(), to: path, err: (error as Error).message },
        'could not move the legacy non-ASCII task-home; old files remain at the old path',
      );
    }
    await mkdir(path, { recursive: true });
    return path;
  },
});
