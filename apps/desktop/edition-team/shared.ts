import type { SharedEdition } from '@gugu/edition-api/contract/shared'
import { teamAccountTokenHint } from './wire/team-account-claims'
import { isTeamInvitationLink } from './wire/team-invitation-link'
import { withTeamPublish } from './wire/team-realtime'

/** The team edition. Still the default while its code moves in here; it leaves this repository afterwards. */
export const edition: SharedEdition = {
  accountKind(metadata) {
    const kind = metadata?.gugu_account_kind
    if (kind === undefined || kind === null || kind === 'personal') return 'personal'
    return kind === 'team_member' || kind === 'team_login_anchor' ? kind : 'unknown'
  },
  accountTokenKind(accessToken) {
    const hint = teamAccountTokenHint(accessToken)
    return hint === 'team' ? 'managed' : hint
  },
  isAccountLink: isTeamInvitationLink,
  wrapDataClient: withTeamPublish,
}
