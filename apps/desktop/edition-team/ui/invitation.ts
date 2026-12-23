import { platform } from '@gugu/edition-api/platform'
import { createTeamInvitationInbox } from './invitation-state'

export const teamInvitation = createTeamInvitationInbox((receive, overflow) => platform.watchOpenedLinks?.(receive, overflow))
