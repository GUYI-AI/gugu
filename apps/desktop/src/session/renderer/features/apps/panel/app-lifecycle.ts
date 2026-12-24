import { shelfRelation } from '@shared/extensions/catalog';
import { compareExtensionVersions, type ExtensionManifest } from '@shared/extensions/manifest';
import { marketCompatText, type MarketListItem } from '@shared/extensions/market';
import type { SessionTranslate } from '../app-consent';
import type { AppLifecycle } from './app-lifecycle-button';

/** One lifecycle for every market surface; hosts supply their inventory and ability to open a page. */
export function appLifecycle({ installed, enabled, withheld, updateVersion, offered, preinstalled, canOpen }: {
  installed?: ExtensionManifest;
  enabled: boolean;
  /** Why the account may not use the installed App; the market says so of one not installed in `offered.cloud`. */
  withheld?: { label: string; message: string };
  updateVersion?: string;
  offered?: Pick<MarketListItem, 'manifest' | 'cloud'>;
  preinstalled: boolean;
  canOpen: boolean;
}, translate: SessionTranslate): AppLifecycle {
  const refused = withheld ?? offered?.cloud.withheld;
  if (refused) return { kind: 'word', text: refused.label, title: refused.message };
  if (!installed) {
    if (!offered) return null;
    const compat = offered.cloud.compat;
    if (compat) return {
      kind: 'word',
      text: marketCompatText(compat, translate),
      title: translate('apps.compatExplain'),
    };
    return { kind: 'get' };
  }
  if (!enabled) return { kind: 'enable' };
  if (updateVersion && compareExtensionVersions(updateVersion, installed.version) > 0) return { kind: 'update', version: updateVersion };
  if (offered && !offered.cloud.compat && !preinstalled && shelfRelation(offered.manifest, installed) === 'installed-older') {
    return { kind: 'update', version: offered.manifest.version };
  }
  return canOpen ? { kind: 'open' } : { kind: 'word', text: translate('apps.installedMark') };
}
