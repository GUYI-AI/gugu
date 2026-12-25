import type { MainEdition } from '@gugu/edition-api/contract/main'
import { FundingError } from '@gugu/edition-api/main'
import { edition as shared } from './shared'

/** The person always pays. An account this edition does not serve is refused before any request is made. */
function personOnly(accessToken: string): void {
  if (shared.accountTokenKind(accessToken) !== 'personal') throw new FundingError('identity_required')
}

export const edition: MainEdition = {
  id: 'personal',
  tools: { offeredTo: () => false, owns: () => false, list: async () => [] },
  apps: { refusals: () => ({ all: null, apps: {} }), subscribe: () => () => {}, refresh: async () => {} },
  funding: {
    stored: () => undefined,
    claim: async ({ auth }) => { personOnly(auth.accessToken); return null },
    assertActor: () => {},
    assertSession: () => {},
    renewal: (auth) => { personOnly(auth.accessToken); return () => {} },
    verify: async () => { throw new FundingError('identity_required') },
    stop: () => null,
    refusal: () => ({ code: 'access_denied', message: '' }),
  },
}
