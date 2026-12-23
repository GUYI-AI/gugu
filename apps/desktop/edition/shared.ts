import type { DataClient, SharedEdition } from '@gugu/edition-api/contract/shared'

/** The personal edition. An account of any other kind is `unknown`, so what depends on the kind fails closed. */
export const edition: SharedEdition = {
  sessionCopy: { 'zh-CN': {}, 'en-US': {} },
  accountKind(metadata) {
    const kind = metadata?.gugu_account_kind
    return kind === undefined || kind === null || kind === 'personal' ? 'personal' : 'unknown'
  },
  accountTokenKind(accessToken) {
    try {
      const encoded = accessToken.split('.')[1]
      if (!encoded) return 'personal' // Local providers carry no account marker.
      const padded = encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encoded.length / 4) * 4, '=')
      const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), (value) => value.charCodeAt(0))))
      return this.accountKind(claims?.app_metadata) === 'personal' ? 'personal' : 'unknown'
    } catch { return 'unknown' }
  },
  isAccountLink: () => false,
}

export function wrapDataClient<T extends DataClient>(client: T, _accessToken: () => Promise<string | null>, _fetcher: typeof fetch): T {
  return client
}
