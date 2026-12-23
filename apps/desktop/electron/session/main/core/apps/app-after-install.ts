import { onAppWindow, refreshAppLists } from './app-window-link';
import {
  stopAppBackground,
  syncAppBackgrounds,
} from '@main/core/apps/app-background';
import { retireAppPrograms } from '@main/core/apps/app-programs';
import { log } from '@main/lib/logger';

/**
 * What has to happen once a bundle's files are in place — whoever installed it.
 *
 * One function because there are two install paths (Settings, and an agent's
 * `app_install`) and they must leave the app in the same state. They did not:
 * the agent path skipped all of this, so an extension an agent installed had no
 * background page — its tools answered "no running background page" — and an
 * upgrade an agent installed kept serving the previous version. Refs #6387.
 */
export async function applyInstalledApp(installed: { manifest: { id: string } }): Promise<boolean> {
  const id = installed.manifest.id;
  // The bundle is already on disk. An absent window has no pages to refresh.
  // Its next activation reads the new files and grants.
  try {
    await onAppWindow({ kind: 'installed', appId: id });
    return true;
  } catch (error) {
    log.warn('App installed but its open pages could not refresh', { extensionId: id, error });
    return false;
  } finally {
    // 升版时后台跑的还是上一版的文件 —— 与 reloadExtensionSurfaces 同一个理由,
    // 只是后台没有「可见的面」提醒任何人它旧了,所以更要在这里换掉。首次安装则是在这里拉起。
    stopAppBackground(id);
    syncAppBackgrounds();
    // #6615 升级立即对所有会话生效:旧版程序退出池子,下一次调用(不论哪条会话)起新版。
    void retireAppPrograms(id).catch(error => {
      log.warn('Extension program retirement failed after install', { extensionId: id, error });
    });
    // 摩擦单 F87: the files it claims open with it now — open group pages list again, and show so at once.
    refreshAppLists();
  }
}
