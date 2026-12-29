import type { AppIdentity } from '@shared/extensions/app-identity';
import type { AppInstallConsentRequest, AppInstallConsentResult } from '@shared/extensions/host-actions';
import type { ExtensionManifest } from '@shared/extensions/manifest';
import { requireAppPlatform } from '@shared/extensions/app-platforms';
import type { AppOrigin } from '@shared/extensions/upgrade';
import { agreeThenInstall, type InstallConsent } from '@shared/extensions/install-consent-flow';
import type { AppPublisher, InstalledApp } from './apps-service';

import { applyInstalledApp } from './app-after-install';
import { actInWindow, announceInstalledChanged, requestAppInstallConsent } from './app-bridge-relay';
import { appsService } from './apps-root';
import { recordMarketInstall } from './market-ranking';
import { log } from '@main/lib/logger';

/**
 * An App's files, ready here and read (a folder the person or an agent named, a market package fetched and checked, a
 * chat's card downloaded and unpacked) — and what its own source decided about asking. Where they came from is the
 * caller's; from here on every install is the same.
 */
interface PreparedInstall {
  variant?: import('@shared/extensions/variants').AppVariant;
  dir: string;
  manifest: ExtensionManifest;
  manifestDigest: string;
  origin: AppOrigin;
  /** Who published these bytes (app-identity.ts); the market's is gugu's. */
  publisher?: AppPublisher;
  /** A market install's record of these bytes: the index row's source and, for a compiled release, its verified proof (#1931). */
  marketRecord?: import('@shared/extensions/market').MarketInstallRecord;
  /** Whether installing this asks the person by itself: what it newly declares, or another source replacing one here. */
  asks: boolean;
  /** What the sheet shows of it beyond the manifest: the App it replaces, the grants taken back, where it came from. */
  sheet: Omit<AppInstallConsentRequest, 'sourceDir' | 'manifest' | 'manifestDigest' | 'given'>;
  /** What it gives where it lands (`installGrant`): every agent on a first install, or the chat an install again is for. */
  places: { chatId?: string; identity: AppIdentity | null };
}

export interface InstallDependencies {
  requestInstallConsent?: (request: AppInstallConsentRequest) => Promise<AppInstallConsentResult>;
  notifyInstalledChanged?: () => Promise<void>;
  /** What the person agreed to for this App on another of their computers (account-apps-machine.ts). */
  agreedInAccount?: (identity: AppIdentity, manifest: ExtensionManifest, origin: AppOrigin) => Promise<{ everyAgent: boolean } | null>;
  /** False means the bundle is installed but open pages could not refresh. */
  afterInstall?: (installed: InstalledApp) => boolean | void | Promise<boolean | void>;
}

type PreparedOutcome =
  | { outcome: 'ask'; ask: Omit<AppInstallConsentRequest, 'sourceDir'>; asks: boolean }
  | { outcome: Exclude<AppInstallConsentResult['outcome'], 'confirmed'> }
  | {
      outcome: 'confirmed';
      installed: InstalledApp;
      /** Whether it was the person's to agree to (asked here, or agreed to elsewhere). */
      asked: boolean;
      /** Whether the window was told and drew its tabs (an agent's answer says so; F52). */
      announced: 'shown' | 'pending' | 'failed';
      /** The chat it was asked for and could not be given (`recordInstallGrant`): the window and the agent's answer say so. */
      notGivenAt?: { id: string; name: string };
    };

/** What an agent's answer adds when the chat it installed for was not given the App: said, so it tells the person. */
export function notGivenNoteOf(done: { notGivenAt?: { id: string; name: string } }): { notGivenAt: { id: string; name: string }; notGivenNote: string } | null {
  return done.notGivenAt ? {
    notGivenAt: done.notGivenAt,
    notGivenNote: `Installed, but "${done.notGivenAt.name}" was not given it (its row could not be written). The person can add that chat on the App's page in Apps (「市场」 in Chinese).`,
  } : null;
}

/** An account that cannot be read asks the person, as for any install. */
const agreedElsewhere: NonNullable<InstallDependencies['agreedInAccount']> = async (identity, manifest, origin) => {
  try {
    return await (await import('./account-apps-machine')).agreedInAccount(identity, manifest, origin);
  } catch (error) {
    log.warn(`the account could not be read for ${manifest.id}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
};

/**
 * One install, wherever its files came from (161 10-15: one path, never one per caller): the consent bound to the manifest
 * digest, the files landed (`installFromDirectory`), what it gives here recorded before it goes live (a session asking about
 * it reads that: `recordInstallGrant`, this computer's half only), its tabs and programs on, the window told — told, not
 * waited on (F52).
 */
export async function installPrepared(prepared: PreparedInstall, consent: InstallConsent, dependencies: InstallDependencies = {}): Promise<PreparedOutcome> {
  const { manifest, manifestDigest } = prepared;
  requireAppPlatform(manifest, 'desktop');
  const given = await import('./app-given');
  const first = appsService().isFirstInstallOf(manifest.id, prepared.places.identity);
  const grant = await given.installGrant(manifest, first, prepared.places.chatId, prepared.places.identity);
  const ask: Omit<AppInstallConsentRequest, 'sourceDir'> = { manifest, manifestDigest, ...prepared.sheet, ...(grant ? { given: grant } : {}) };
  const { identity, chatId } = prepared.places;
  const agreed = identity && !appsService().isInstalled(manifest.id)
    ? await (dependencies.agreedInAccount ?? agreedElsewhere)(identity, manifest, prepared.origin)
    : null;
  // Agreed on another computer: not asked again, unless it is also for a chat that agreement does not reach.
  const covered = !!agreed && (agreed.everyAgent || !chatId);
  const asks = !covered && (prepared.asks || grant !== null);
  let notGivenAt: { id: string; name: string } | null = null;
  let refreshed = true;
  const done = await agreeThenInstall(ask, asks, consent, () => (dependencies.requestInstallConsent ?? requestAppInstallConsent)({ sourceDir: prepared.dir, ...ask }), async () => {
    // A market install keeps where its code is (`marketSource`): the sheet's first line names it.
    const installed = appsService().installFromDirectory(prepared.dir, manifestDigest, prepared.origin, prepared.publisher, prepared.variant, prepared.marketRecord ?? prepared.sheet.market?.source);
    notGivenAt = await given.recordInstallGrant(installed.manifest.id, grant);
    refreshed = (await (dependencies.afterInstall ?? applyInstalledApp)(installed)) !== false;
    return installed;
  });
  if (done.outcome === 'ask') return { outcome: 'ask', ask, asks };
  if (done.outcome !== 'confirmed') return done;
  // 首页精选按近期安装量排(owner 10-19):一个人第一次从市场装一个 App,记一票。只在这里记 —— 首启默认组、预装走的不是这个函数,
  // 天然不算;卡片、文件夹装的不是市场(owner「按建议」不算)。安装已经成了,记票失败只进日志,❌ 让人重装。
  if (prepared.origin === 'market' && first) {
    void recordMarketInstall(manifest.id).catch((error: unknown) =>
      log.error(`market install not recorded for ${manifest.id}: ${error instanceof Error ? error.message : String(error)}`)
    );
  }
  const announced = await announceInstalledChanged(dependencies.notifyInstalledChanged, refreshed);
  if (!notGivenAt) return { outcome: 'confirmed', installed: done.installed, asked: asks, announced };
  // 「没加上群 X，去 App 页加」: told in the window, not waited on — the install stands either way.
  const chat: { id: string; name: string } = notGivenAt;
  void actInWindow({ kind: 'notGivenAt', extensionId: manifest.id, chat }).catch((error: unknown) =>
    log.warn(`the window was not told ${manifest.id} was not given ${chat.id}: ${error instanceof Error ? error.message : String(error)}`)
  );
  return { outcome: 'confirmed', installed: done.installed, asked: asks, announced, notGivenAt: chat };
}
