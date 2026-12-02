import { compatOf, marketCompatText, pickForHost, type CloudMarketEntry, type MarketCodeSource, type MarketHost, type MarketIndex, type MarketIndexVersion, type MarketUpdatesSummary, type MarketVersionHistoryEntry } from '../../session/shared/extensions/market'
import { marketEntriesFrom, marketHistoryFrom, marketListingFrom, marketMetaPath, marketUpdatesFrom, type MarketListing } from '../../session/shared/extensions/market-entries'
import { marketSnapshotSource, type MarketRefreshed, type MarketSnapshotStore } from '../../session/shared/extensions/market-snapshot'
import { appPlatformDeclarationProblems, requireAppPlatform, type AppPlatform } from '../../session/shared/extensions/app-platforms'
import type { MarketReleaseProof } from '../../session/shared/extensions/market'
import {
  MAX_RELEASE_MANIFEST_BYTES, RELEASE_SIGNATURE_BYTES, releaseProof, releaseRequired, SHIPPED_RELEASE_TRUST, verifyMarketRelease,
  type ReleaseTrustTable, type SignedRelease,
} from '../../session/shared/extensions/release/release-trust-web'

/**
 * The App market as the phone reads it (L9; 161 10-15: the phone installs market Apps). The same `market/index.json` the
 * desktop reads, read through the shell (`read`: GuguAppStore.marketRead — the download site sends no CORS headers, so the
 * page cannot read it itself), and the same answers from it: which version this phone gets (`pickForHost`), what to tell
 * about what is installed (`marketUpdatesFrom`), every card (`marketEntriesFrom`). A package is checked against the size and
 * sha256 its row recorded before anything else reads it — as main does before unpacking (market-catalog.ts `materialize`).
 * The index in hand is the desktop's too (market-snapshot.ts, kept where `store` keeps it): the 「App」 page answers from it at
 * once and asks the download site behind it; an install takes the index now.
 */

/** A version fetched from the market, checked: its bytes, and what its row says about it. */
interface MarketPackage {
  bytes: Uint8Array
  version: string
  sha256: string
  source: MarketCodeSource
  releaseNotes: string
  /** #1931 Its signed release, verified before the package was fetched: only for an App the trust table names. */
  release?: { release: SignedRelease; proof: MarketReleaseProof }
}

interface PhoneMarket {
  /** Catalog preview for this phone or for a desktop install target. */
  entries(fresh?: boolean, platform?: AppPlatform): Promise<CloudMarketEntry[]>
  /** This published version's product page text and screenshot URLs (the desktop's `listing`). */
  listing(extensionId: string, version: string): Promise<MarketListing>
  /** One file under the market's `media/` (a screenshot), through the shell: the page cannot read its bytes itself. */
  media(relativePath: string): Promise<Uint8Array>
  /** Every version of one App, newest first, each with whether this phone can install it — the desktop's version history. */
  history(extensionId: string): Promise<MarketVersionHistoryEntry[]>
  /** Updates, withdrawn versions, deprecations for these installed Apps — from the index in hand. */
  updatesFor(installed: readonly { id: string; version: string; fromMarket?: boolean }[]): Promise<MarketUpdatesSummary>
  /** One version — this phone's when none is named — fetched and checked; what cannot be installed says why. */
  fetch(extensionId: string, version?: string): Promise<MarketPackage>
  /**
   * #1931 The version this build would take of an App on any platform, fetched and checked as `fetch` checks: for the data
   * it carries (the assistant App's rules), never to install or run here.
   */
  fetchData(extensionId: string): Promise<MarketPackage>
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
  const snapshot = marketSnapshotSource({ readIndex: async () => new TextDecoder().decode(await read('index.json')), store, onFailure: onRefreshFailure })
  const index = async (fresh: boolean): Promise<MarketIndex> => (await (fresh ? snapshot.fresh() : snapshot.current())).index
  const download = (extensionId: string, row: MarketIndexVersion) =>
    downloadPhoneMarketPackage(read, host, trust, extensionId, row)

  return {
    entries: async (fresh = false, platform) => {
      const snapshot = await index(fresh)
      const current = host()
      return marketEntriesFrom(snapshot.apps, platform ? { ...current, platform } : current, urlOf, snapshot.hostApi).extensions
    },
    listing: async (extensionId, version) =>
      marketListingFrom(new TextDecoder().decode(await read(marketMetaPath(extensionId, version))), extensionId, version, urlOf),
    media: async (relativePath) => {
      if (!relativePath.startsWith('media/')) throw new Error(`Not a market media path: ${relativePath}`)
      return read(relativePath)
    },
    history: async (extensionId) => {
      const snapshot = await index(false)
      return marketHistoryFrom(snapshot.apps.find((app) => app.id === extensionId) ?? null, host(), snapshot.hostApi)
    },
    updatesFor: async (installed) => marketUpdatesFrom(await index(false), host(), installed, new Date().toISOString()),
    refresh: () => snapshot.refresh(),
    onRefreshed: (listener) => snapshot.onRefreshed(listener),
    fetch: async (extensionId, version) => {
      const snapshot = await index(true)
      const row = phoneInstallVersion(snapshot, extensionId, version, host)
      return download(extensionId, row)
    },
    fetchData: async (extensionId) => {
      const snapshot = await index(true)
      const app = snapshot.apps.find((entry) => entry.id === extensionId)
      const row = app ? pickForHost(app.versions, host(), snapshot.hostApi).chosen : null
      if (!row) throw new Error(`The market has no App "${extensionId}"`)
      return download(extensionId, row)
    },
  }
}

function phoneInstallVersion(snapshot: MarketIndex, extensionId: string, version: string | undefined, host: () => MarketHost): MarketIndexVersion {
  const app = snapshot.apps.find((entry) => entry.id === extensionId)
  if (!app) throw new Error(`The market has no App "${extensionId}"`)
  const row: MarketIndexVersion | null = version
    ? (app.versions.find((entry) => entry.version === version) ?? null)
    : pickForHost(app.versions.filter((entry) => appPlatformDeclarationProblems(entry.manifest, 'phone').length === 0), host(), snapshot.hostApi).chosen
  if (!row) throw new Error(`${extensionId}${version ? `@${version}` : ''} is no longer available in the market`)
  if (row.yanked) throw new Error(`${extensionId}@${row.version} was withdrawn: ${row.yanked.reason}`)
  requireAppPlatform(row.manifest, 'phone')
  const compat = compatOf(row, host(), snapshot.hostApi)
  if (compat) {
    throw new Error(`${extensionId}@${row.version} ${marketCompatText(compat)}`)
  }
  return row
}

/**
 * #1931 An App the trust table names comes only as its signed release, as on the desktop (market-catalog.ts
 * `materialize`): `release.json` and its signature fetched and verified — the market's own contract, the shipped keys,
 * scope and revocation, this App and version, the very package the index names, this gugu inside its range — before the
 * package is. A version listed without one is refused. Every other App is fetched as before.
 */
async function readPhoneMarketRelease(read: MarketRead, host: () => MarketHost, trust: ReleaseTrustTable, extensionId: string, row: MarketIndexVersion) {
  if (!releaseRequired(trust, extensionId)) return undefined
  if (!row.release) throw new Error(`${extensionId}@${row.version} is listed without the signed release gugu requires for it`)
  try {
    const raw = await read(row.release.manifest, MAX_RELEASE_MANIFEST_BYTES)
    const signature = await read(row.release.signature, RELEASE_SIGNATURE_BYTES)
    const release = verifyMarketRelease(
      { appId: extensionId, version: row.version, keyId: row.release.keyId, raw, signature, appZip: { sha256: row.sha256, bytes: row.bytes }, appVersion: host().appVersion },
      trust,
    )
    return { release, proof: releaseProof(row.release.keyId, raw, signature) }
  } catch (error) {
    throw new Error(`${extensionId}@${row.version} failed the release check: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function downloadPhoneMarketPackage(read: MarketRead, host: () => MarketHost, trust: ReleaseTrustTable, extensionId: string, row: MarketIndexVersion): Promise<MarketPackage> {
  const signed = await readPhoneMarketRelease(read, host, trust, extensionId, row)
  // No more than the row says it is: the shell stops a bigger one while it comes (it is held in memory whole, twice).
  const bytes = await read(row.bundle, row.bytes)
  if (bytes.byteLength !== row.bytes) throw new Error(`${extensionId}@${row.version}: got ${bytes.byteLength} bytes, the market recorded ${row.bytes}`)
  const sha256 = hex(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  // Consent binds a manifest, not code: anyone able to swap the file on the download site could put other code under
  // a list of permissions already agreed to. This is what stops that.
  if (sha256 !== row.sha256) throw new Error(`${extensionId}@${row.version}: the file does not match what was published`)
  return { bytes, version: row.version, sha256, source: row.source, releaseNotes: row.releaseNotes, ...(signed ? { release: signed } : {}) }
}

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
