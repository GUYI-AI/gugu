import { isValidExtensionId } from '../../../../../src/session/shared/extensions/manifest';
import { APP_PARTITION_PREFIX, APP_SCHEME } from '../../../../foundation/app-scheme';

/**
 * Naming and matching rules for the isolated surface an extension renders in.
 * Shared because the renderer builds the <webview> src/partition while the main
 * process enforces both; one vocabulary, no second copy to drift. Refs #2374.
 */

export { APP_PARTITION_PREFIX, APP_SCHEME };

/** An App's session on this device: one per App, whoever is signed in — as a website's storage is the browser's (主人 10-01). */
export function appPartition(appId: string): string {
  return `${APP_PARTITION_PREFIX}${appId}`;
}

/** Extension id owning a partition, or null when it is not an extension partition. */
export function appIdFromPartition(partition: string): string | null {
  if (!partition.startsWith(APP_PARTITION_PREFIX)) return null;
  const appId = partition.slice(APP_PARTITION_PREFIX.length);
  return isValidExtensionId(appId) ? appId : null;
}

/** The extension's origin: one per extension, so nothing is shared between them. */
export function appOrigin(appId: string): string {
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

export { networkHostMatches, networkHostAllowed } from '../../../../../src/session/shared/extensions/network-host';
