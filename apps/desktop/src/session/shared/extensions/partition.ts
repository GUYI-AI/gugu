import { isValidExtensionId } from './manifest';
import { APP_PARTITION_PREFIX, APP_SCHEME } from './scheme';

/**
 * Naming and matching rules for the isolated surface an extension renders in.
 * Shared because the renderer builds the <webview> src/partition while the main
 * process enforces both; one vocabulary, no second copy to drift. Refs #2374.
 */

export { APP_PARTITION_PREFIX, APP_SCHEME };

/** An App's session on this device: one per account and App. `accountId` null: the computer's, while the accounts' sessions run in the window. */
export function appPartition(appId: string, accountId: string | null): string {
  return `${APP_PARTITION_PREFIX}${accountId === null ? '' : `${accountId}.`}${appId}`;
}

/** Extension id owning a partition, or null when it is not an extension partition. */
export function appIdFromPartition(partition: string): string | null {
  if (!partition.startsWith(APP_PARTITION_PREFIX)) return null;
  const appId = partition.slice(APP_PARTITION_PREFIX.length).split('.').at(-1)!;
  return isValidExtensionId(appId) ? appId : null;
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
