import { DEFAULT_NPM_REGISTRY_ID, npmRegistryUrl } from '@gugu/session-core/deps';

// Automatic downloads use the same mirror order for connector archives and bundled npm.
const AUTOMATIC_REGISTRIES = ['npmmirror', DEFAULT_NPM_REGISTRY_ID] as const;

export async function withNpmRegistryFallback<T>(subject: string, download: (registry: string) => Promise<T>): Promise<T> {
  const failures: string[] = [];
  for (const id of AUTOMATIC_REGISTRIES) {
    const registry = npmRegistryUrl(id)!;
    try {
      return await download(registry);
    } catch (error) {
      failures.push(`${registry}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Could not download ${subject}. ${failures.join('; ')}`);
}

/**
 * Runs an npm command against the registry the user configured, if their npm config names one (the short
 * `npm config list` listing: npmrc files and npm_config_*, scoped registries included); otherwise mirror first.
 */
export function withConfiguredNpmRegistry<T>(npmConfigListing: string, subject: string, run: (registry?: string) => Promise<T>): Promise<T> {
  return /^(?:@[^: ]+:)?registry\s*=/m.test(npmConfigListing) ? run() : withNpmRegistryFallback(subject, run);
}

// The archive downloader and npm's native per-request retry both wait 2, 4, then 6 seconds.
export const DOWNLOAD_RETRY = { retries: 3, minTimeout: 2_000, factor: 2, maxTimeout: 6_000 } as const;
