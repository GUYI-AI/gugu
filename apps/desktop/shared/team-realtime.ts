import type { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { TEAM_RPC_SCHEMA } from '../edition-team/wire/team-rpc'
import { teamAccountTokenHint } from '../edition-team/wire/team-account-claims'

type Client = ReturnType<typeof createGuguSupabaseClient>
type Broadcast = { type: 'broadcast'; event: string; payload: unknown }
const patched = Symbol('team-publish')
const refused = (code = 'refused') => Object.assign(new Error('Team realtime publication was refused'), { code })

/** The protected team RPC returns SQL void (HTTP success with null), not a WebSocket acknowledgement. */
async function publishTeam(fetcher: typeof fetch, accessToken: string, args: { p_topic: string; p_payload: unknown; p_event: string }): Promise<'ok'> {
  if (!await capabilityOffered('team_org')) throw refused('team_unavailable')
  const response = await fetcher(`${getSupabaseUrl().replace(/\/$/, '')}/rest/v1/rpc/team_publish_realtime`, {
    method: 'POST', headers: { apikey: getSupabaseAnonKey(), Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'Content-Profile': TEAM_RPC_SCHEMA },
    body: JSON.stringify(args), signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw refused() })
  if (!response.ok || (response.status !== 204 && await response.json() !== null)) throw refused()
  return 'ok'
}

/**
 * @@@team-publish — a team session is read-only on the Realtime socket (the backend's fence); what it broadcasts goes
 * out through cloud_team_api.team_publish_realtime on the same topic, which checks the live session and write scope at each
 * call. Topics, joins and everything a personal account does are untouched: callers never learn which kind of account
 * they run under. Patched on each channel the client makes, so `on(...).subscribe()` chains and removeChannel keep the
 * channel object itself.
 */
export function withTeamPublish<T extends Client>(raw: T, accessToken: () => Promise<string | null>, fetcher: typeof fetch): T {
  // Not bound here: a client that never makes a channel (a data-only test double) may lack the method.
  const make = raw.channel
  raw.channel = ((topic: string, options?: Parameters<T['channel']>[1]) => {
    const channel = make.call(raw, topic, options) as ReturnType<T['channel']> & { [patched]?: true }
    if (channel[patched]) return channel
    const send = channel.send.bind(channel)
    channel.send = (async (message: Broadcast, ...rest: unknown[]) => {
      const token = await accessToken()
      const kind = token ? teamAccountTokenHint(token) : 'personal'
      if (kind === 'personal') return send(message, ...(rest as []))
      if (kind !== 'team' || !token || message.type !== 'broadcast' || !message.event) throw refused()
      return publishTeam(fetcher, token, { p_topic: topic, p_payload: message.payload, p_event: message.event })
    }) as typeof channel.send
    channel[patched] = true
    return channel
  }) as T['channel']
  return raw
}
