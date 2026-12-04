// The renderer's calls to the attachments function (core's client, packages/core/src/cloud/attachmentsApi.ts): this build's
// server, the signed-in person's current token. Apart from the send flows (attachmentsEndpoint) so the file reader and the
// upload queue reach it without loading them.
import { configuredEndpoint, type AttachmentsEndpoint } from '@gugu/core/cloud/attachmentsApi'
import { getRendererAccessToken } from '../sessionPublication'

// The token is only the one the session coordinator published, the same source as the data client (supabase.ts's
// accessToken): the data client has no auth session of its own, and auth.getSession() on it throws ("configured with the
// accessToken option").
export async function attachmentsEndpoint(): Promise<AttachmentsEndpoint> {
  const token = getRendererAccessToken()
  if (!token) throw new Error('attachments: not signed in')
  return configuredEndpoint(token)
}
