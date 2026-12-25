import { compatOf, marketCompatText, pickForHost, type CloudMarketEntry, type MarketCodeSource, type MarketHost, type MarketIndex, type MarketIndexVersion, type MarketReleaseProof, type MarketUpdatesSummary, type MarketVersionHistoryEntry } from '../../session/shared/extensions/market'
import { marketEntriesFrom, marketHistoryFrom, marketListingFrom, marketMetaPath, marketUpdatesFrom, type MarketListing } from '../../session/shared/extensions/market-entries'
import { marketExpertsFrom, readMarketExpert, type MarketExpert, type MarketExpertDocument } from '../../session/shared/extensions/market-experts'
import { marketSnapshotSource, type MarketRefreshed, type MarketSnapshotStore } from '../../session/shared/extensions/market-snapshot'
import { appPlatformDeclarationProblems, requireAppPlatform, type AppPlatform } from '../../session/shared/extensions/app-platforms'
import {
  readReleaseFiles, releaseProof, releaseRequired, SHIPPED_RELEASE_TRUST, verifyMarketRelease,
  type ReleaseTrustTable, type SignedRelease,
} from '@renderer/lib/apps/release/release-trust-web'

/**
 * L9; 161 10-15: the phone reads the desktop market index through GuguAppStore.marketRead because the site lacks CORS headers.
 * The desktop and phone share listing, compatibility and update rules. Browsing uses cached data while it refreshes.
 * Installs use a fresh index and verify size and SHA-256 before unpacking, as desktop materialize does.
 */

/** A version fetched from the market, checked: its bytes, and what its row says about it. */
interface MarketPackage {
  bytes: Uint8Array
  version: string
  sha256: string
  source: MarketCodeSource
  releaseNotes: string
  releaseNotesLocalized?: Record<string, string>
  /** #1931 Its signed release, verified before the package was fetched: only for an App the trust table names. */
  release?: { release: SignedRelease; proof: MarketReleaseProof }
}

interface PhoneMarket {
  /** Catalog preview for this phone or for a desktop install target. */
  entries(fresh?: boolean, platform?: AppPlatform): Promise<CloudMarketEntry[]>
  /** This published version's product page text and screenshot URLs (the desktop's `listing`). */
  listing(appId: string, version: string): Promise<MarketListing>
  /** One file under the market's `media/` (a screenshot), through the shell: the page cannot read its bytes itself. */
  media(relativePath: string): Promise<Uint8Array>
  /** Every version of one App, newest first, each with whether this phone can install it — the desktop's version history. */
  history(appId: string): Promise<MarketVersionHistoryEntry[]>
  /** Updates, withdrawn versions, deprecations for these installed Apps — from the index in hand. */
  updatesFor(installed: readonly { id: string; version: string; fromMarket?: boolean }[]): Promise<MarketUpdatesSummary>
  /** The market's experts, and one of them whole (the desktop's `experts` and `expert`). */
  experts(): Promise<{ experts: MarketExpert[]; invalid: string[] }>
  expert(id: string): Promise<MarketExpertDocument>
  /** One version — this phone's when none is named — fetched and checked; what cannot be installed says why. */
  fetch(appId: string, version?: string): Promise<MarketPackage>
  /** #1931 Fetch the compatible release on any platform for its data (such as assistant rules), without installing or running it. */
  fetchData(appId: string): Promise<MarketPackage>
  /** Ask the download site for the index once, and say what came of it (changed / unchanged / failed): the 「App」 page's. */
  refresh(): Promise<MarketRefreshed>
  /** Every time the index was asked for, by whoever (the page, an install). Returns the unsubscribe. */
  onRefreshed(listener: (refreshed: MarketRefreshed) => void): () => void
}

type MarketRead = (relativePath: string, maxBytes?: number) => Promise<Uint8Array>

export function phoneMarket(
  read: MarketRead,
  host: () => MarketHost,
  store: MarketSnapshotStore,
  onRefreshFailure?: (error: unknown) => void,
  urlOf: (relativePath: string) => string = (relativePath) => relativePath,
  /** #1931 Which Apps come only as a signed release, and their keys: the table this build ships (tests pass their own). */
  trust: ReleaseTrustTable = SHIPPED_RELEASE_TRUST,
): PhoneMarket {
  const readText = async (path: string) => new TextDecoder().decode(await read(path))
  // The page's own fetch revalidates index.json through the WebView's HTTP cache: no ETag of ours to carry.
  const snapshot = marketSnapshotSource({ readIndex: async () => ({ text: await readText('index.json'), etag: null }), store, onFailure: onRefreshFailure })
  const index = async (fresh: boolean) => (await (fresh ? snapshot.fresh() : snapshot.current())).index
  const download = (appId: string, row: MarketIndexVersion) =>
    downloadPhoneMarketPackage(read, host, trust, appId, row)

  return {
    entries: async (fresh = false, platform) => {
      const snapshot = await index(fresh)
      const current = host()
      return marketEntriesFrom(snapshot.apps, platform ? { ...current, platform } : current, urlOf, snapshot.hostApi).extensions
    },
    listing: async (appId, version) =>
      marketListingFrom(await readText(marketMetaPath(appId, version)), appId, version, urlOf),
    media: async (relativePath) => {
      if (!relativePath.startsWith('media/')) throw new Error(`Not a market media path: ${relativePath}`)
      return read(relativePath)
    },
    experts: async () => marketExpertsFrom(await index(false), urlOf),
    expert: async (id) => readMarketExpert(await index(true), id, read, urlOf),
    history: async (appId) => {
      const snapshot = await index(false)
      return marketHistoryFrom(snapshot.apps.find((app) => app.id === appId) ?? null, host(), snapshot.hostApi)
    },
    updatesFor: async (installed) => marketUpdatesFrom(await index(false), host(), installed, new Date().toISOString()),
    refresh: () => snapshot.refresh(),
    onRefreshed: (listener) => snapshot.onRefreshed(listener),
    fetch: async (appId, version) =>
      download(appId, phoneInstallVersion(await index(true), appId, version, host)),
    fetchData: async (appId) => {
      const snapshot = await index(true)
      const app = snapshot.apps.find((entry) => entry.id === appId)
      const row = app ? pickForHost(app.versions, host(), snapshot.hostApi).chosen : null
      if (!row) throw new Error(`The market has no App "${appId}"`)
      return download(appId, row)
    },
  }
}

function phoneInstallVersion(snapshot: MarketIndex, appId: string, version: string | undefined, host: () => MarketHost): MarketIndexVersion {
  const app = snapshot.apps.find((entry) => entry.id === appId)
  if (!app) throw new Error(`The market has no App "${appId}"`)
  const row: MarketIndexVersion | null = version
    ? (app.versions.find((entry) => entry.version === version) ?? null)
    : pickForHost(app.versions.filter((entry) => appPlatformDeclarationProblems(entry.manifest, 'phone').length === 0), host(), snapshot.hostApi).chosen
  if (!row) throw new Error(`${appId}${version ? `@${version}` : ''} is no longer available in the market`)
  if (row.yanked) throw new Error(`${appId}@${row.version} was withdrawn: ${row.yanked.reason}`)
  requireAppPlatform(row.manifest, 'phone')
  const compat = compatOf(row, host(), snapshot.hostApi)
  if (compat) throw new Error(`${appId}@${row.version} ${marketCompatText(compat)}`)
  return row
}

/**
 * #1931 Use the shipped trust keys before downloading a required release. Verify scope, revocation,
 * exact App release and package, and compatibility with this host. Reject a missing required signature.
 */
async function readPhoneMarketRelease(read: MarketRead, host: () => MarketHost, trust: ReleaseTrustTable, appId: string, row: MarketIndexVersion) {
  if (!releaseRequired(trust, appId)) return undefined
  if (!row.release) throw new Error(`${appId}@${row.version} is listed without the signed release gugu requires for it`)
  try {
    const { raw, signature } = await readReleaseFiles(row.release, read)
    const release = verifyMarketRelease(
      { appId, version: row.version, keyId: row.release.keyId, raw, signature, appZip: { sha256: row.sha256, bytes: row.bytes }, appVersion: host().appVersion },
      trust,
    )
    return { release, proof: releaseProof(row.release.keyId, raw, signature) }
  } catch (error) {
    throw new Error(`${appId}@${row.version} failed the release check: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function downloadPhoneMarketPackage(read: MarketRead, host: () => MarketHost, trust: ReleaseTrustTable, appId: string, row: MarketIndexVersion): Promise<MarketPackage> {
  const signed = await readPhoneMarketRelease(read, host, trust, appId, row)
  // No more than the row says it is: the shell stops a bigger one while it comes (it is held in memory whole, twice).
  const bytes = await read(row.bundle, row.bytes)
  if (bytes.byteLength !== row.bytes) throw new Error(`${appId}@${row.version}: got ${bytes.byteLength} bytes, the market recorded ${row.bytes}`)
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  // Consent binds a manifest, not code: anyone able to swap the file on the download site could put other code under
  // a list of permissions already agreed to. This is what stops that.
  if (sha256 !== row.sha256) throw new Error(`${appId}@${row.version}: the file does not match what was published`)
  return { bytes, version: row.version, sha256, source: row.source, releaseNotes: row.releaseNotes, releaseNotesLocalized: row.releaseNotesLocalized, ...(signed ? { release: signed } : {}) }
}
