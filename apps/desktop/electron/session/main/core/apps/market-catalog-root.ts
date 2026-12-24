import { CN_BUILD } from '@gugu/core/shared/region'
import { egress } from '@gugu/core/shared/egress'
import { app } from 'electron';
import { hostCopy } from '../../../../foundation/host-locale-store';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { appVersion, events, log } from '../session-extension-services';
import { currentMarketHost } from '@shared/extensions/market';
import { marketRefreshedChannel } from '@shared/extensions/marketEvents';
import type { MarketSnapshotStore } from '@shared/extensions/market-snapshot';
import { DownloadSiteMarketBackend } from './download-site';
import { CloudAppMarket } from './market-catalog';

// The native host and the renderer read the same build input in vite.config.mts.
declare const __GUGU_MARKET_URL__: string;

// 市场从公开下载站的 market/ 读取。userData 中的快照先写临时文件再换名，启动可先用上次目录。
// This is the Electron wiring; keeping market-catalog.ts independent allows download, verification and unpacking against a temporary directory.
function snapshotFileStore(file: string): MarketSnapshotStore {
  return {
    read: async () => {
      try {
        return await fs.promises.readFile(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('The kept App market index could not be read:', error);
        return null;
      }
    },
    // Rename only complete snapshots; a failed disk read or write loses only the fast initial catalogue, not access to the market.
    write: async (text) => {
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(`${file}.next`, text, 'utf8');
        await fs.promises.rename(`${file}.next`, file);
      } catch (error) {
        log.warn('The App market index could not be kept:', error);
      }
    },
  };
}

// The China build has no App market: every reader (the page, chat offers, the agents' app tools, updates) gets this.
const noMarket = async (): Promise<never> => {
  // Shown to the person as it is (a shared App link's notice).
  throw new Error(hostCopy().hostErrors.noAppMarket);
};

let market: CloudAppMarket | null = null;

/**
 * 解包落在 userData 下自己的目录里,而不是系统临时目录:安装要读它,而 macOS 的
 * `/tmp` 会被系统按自己的节奏清 —— 一个正在等用户点头的包被清掉,安装会以
 * 「文件夹不见了」失败,而用户什么都没做错。
 */
function marketDir(): string {
  return path.join(app.getPath('userData'), 'extension-market');
}

/**
 * 下载站的 `market/` 根。开发形态(没打包)可以用 `GUGU_MARKET_BASE` 指到一份本地测试市场(#7059:线上市场还是空的,
 * 改版要对着真有 App 的一份看);打包出去的咕咕只认 updateFeeds.json 那一个地址。
 */
function marketBase(): string {
  const override = process.env.GUGU_MARKET_BASE?.trim();
  if (override && !app.isPackaged) return override.endsWith('/') ? override : `${override}/`;
  return __GUGU_MARKET_URL__;
}

export function cloudAppMarket(): CloudAppMarket {
  if (!market) {
    const base = marketBase();
    // 读下载站走 Chromium 的网络栈和它的 HTTP 缓存:README、截图、包都是内容哈希路径、immutable,重启后从磁盘答,❌ 每次重取
    // (Node fetch 没有缓存,owner 10-30「既然曾经缓存过,为什么又要失效又要重新读取」);目录照它自己的 max-age=60。
    market = new CloudAppMarket(new DownloadSiteMarketBackend(base, undefined, CN_BUILD ? noMarket : egress.fetch), {
      stagingRoot: path.join(marketDir(), 'staging'),
      heldRoot: path.join(marketDir(), 'held'),
      resolveHost: async () => currentMarketHost(await appVersion(), 'desktop'),
      snapshotStore: snapshotFileStore(path.join(marketDir(), 'index-snapshot.json')),
      scope: base,
      onRefreshFailure: (error) => log.warn('App market index not refreshed; the one in hand stays:', error),
    });
    // 上一次运行留着、没等到点头的那几份,在这一次第一次用市场时扫掉。
    market.sweepHeld();
    // 每一趟取目录的结果都告诉界面(打开页面那一趟、安装时现取的那一趟):变了,市场页和更新检查一起重读。
    market.onRefreshed((refreshed) => events.emit(marketRefreshedChannel, refreshed));
  }
  return market;
}
