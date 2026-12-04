import { teamActivityOwner } from '../../shared/team-account-claims'
import { makeIdentityClient, onElectronCloudAnswer } from '../supabase'
import { createLogger } from '../lib/logger'
import { teamActivityEvent, teamActivityRpcError, TeamActivityUploadError, type TeamActivityTransport } from '../session/main/core/activity/team-upload'

type Start = (transport: TeamActivityTransport) => { connected(): void; stop(): void }
type Auth = { userId: string; accessToken: string }

export function installTeamActivityTransport(start: Start, owner: () => string | null,
  getAuth: () => Promise<Auth | null>, resolveDeviceId: () => Promise<string | null>) {
  const upload = start({
    owner,
    async send(expected, batch) {
      const deviceId = await resolveDeviceId()
      const auth = await getAuth()
      if (!deviceId) throw new TeamActivityUploadError('offline', 'Team activity is waiting for device registration')
      if (!auth || teamActivityOwner(auth) !== expected || owner() !== expected) {
        throw new Error('Team activity upload is waiting for the signed-in member and device')
      }
      const events = batch.map(row => teamActivityEvent(row, deviceId))
      const { data, error, status } = await makeIdentityClient(auth.accessToken).schema('public')
        .rpc('team_activity_append', { p_events: events })
      if (error) throw teamActivityRpcError(status, error)
      const counts = [data?.accepted, data?.duplicate, data?.expired]
      if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) || counts.reduce((a, b) => a + b, 0) !== events.length) {
        throw new Error('Invalid team activity upload receipt')
      }
    },
    failed: error => createLogger('team/activity').warn({ reason: String(error) }, 'Team activity delivery deferred'),
  })
  const unsubscribe = onElectronCloudAnswer(upload.connected)
  return () => { unsubscribe(); upload.stop() }
}
