import { isValidExtensionId } from './manifest';
import { shortId, shortName } from '../short-id';
import { APP_PARTITION_PREFIX, APP_SCHEME } from './scheme';

/**
 * Naming and matching rules for the isolated surface an extension renders in.
 * Shared because the renderer builds the <webview> src/partition while the main
 * process enforces both; one vocabulary, no second copy to drift. Refs #2374.
 */

export { APP_PARTITION_PREFIX, APP_SCHEME };

/** An App's session on this device: one per account and App. `accountId` null: the computer's, while the accounts' sessions run in the window. */
export function appPartition(appId: string, accountId: string | null): string {
  return `${appPartitionPrefix(accountId)}${shortName(appId)}`;
}

/** Every App partition of an account (null: the computer's) starts with this. */
export function appPartitionPrefix(accountId: string | null): string {
  return `${APP_PARTITION_PREFIX}${accountId === null ? '0' : shortId(accountId)}-`;
}

/** Whether a partition is some App's. Which one is not read off the name: compare with `appPartition` of those there are. */
export function isAppPartition(partition: string): boolean {
  return partition.startsWith(APP_PARTITION_PREFIX);
}

// An earlier name: `gugu-extension-<app>`, with `<account>.` ahead of the App for an account's.
const OLD_APP_DIR = /^gugu-extension-(?:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.)?([a-z0-9][a-z0-9-]{1,63})$/;

/** The folder name an App's partition of the earlier naming has now; null for any other. */
export function renamedAppPartitionDir(name: string): string | null {
  const [, accountId, appId] = OLD_APP_DIR.exec(name) ?? [];
  return appId ? appPartition(appId, accountId ?? null).slice('persist:'.length) : null;
}

/** The extension's origin: one per extension, so nothing is shared between them. */
function appOrigin(appId: string): string {
  return `${APP_SCHEME}://${appId}`;
}

/** URL of a bundle-relative file, e.g. the manifest entry. */
export function appResourceUrl(appId: string, relativePath: string): string {
  const normalized = relativePath.replace(/^\/+/, '');
  return `${appOrigin(appId)}/${normalized}`;
}

/**
 * Extension id addressed by a gugu-ext:// URL, or null if the URL is not one
 * (or names an id that could never be installed).
 */
export function appIdFromUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${APP_SCHEME}:`) return null;
  return isValidExtensionId(parsed.hostname) ? parsed.hostname : null;
}

export { networkHostMatches, networkHostAllowed } from './network-host';
