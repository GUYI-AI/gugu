import type { EditionTools } from '@gugu/edition-api/contract/main'
import { capabilityOffered } from '@gugu/edition-api/main'
import { isTeamReadTool, teamCatalogTools } from './tools'

export const tools: EditionTools = {
  // Only a cheap discovery hint; the billing service still verifies session, membership and role on every call.
  offeredTo(accessToken) {
    try {
      return JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8')).app_metadata?.gugu_account_kind === 'team_member'
    } catch { return false }
  },
  owns: isTeamReadTool,
  // Needs the installation's team organization and billing, asked at each call (never latched).
  async list(session, name) {
    return await capabilityOffered('team_org') && await capabilityOffered('billing') ? teamCatalogTools(session, name) : []
  },
}
