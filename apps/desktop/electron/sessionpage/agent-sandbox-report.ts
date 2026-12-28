import { orWithoutSandboxRule, rpcData } from '@gugu/core/cloud/groupAdmin'
import { localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent'
import { setSessionLaunchReporter } from '../foundation/session-sandbox'
import { createLogger } from '../lib/logger'
import { makeIdentityClient } from '../supabase'
import { awaitSessionpageCloudIdentity, type SessionpageProvisionDeps } from './emdash-agent-provisioning'

/**
 * @@@agent-sandbox-report - tells the database, at every engine start, whether this computer runs the agent in the sandbox
 * (identity.report_agent_sandbox). The sandbox rule reads the last start on the agent's computer, and an agent nothing was
 * said for counts as not sandboxed: a report that does not arrive costs one question, and the next start says it again.
 */
export function reportAgentSandboxes(deps: Pick<SessionpageProvisionDeps, 'getAuth' | 'resolveDeviceId'>, env: NodeJS.ProcessEnv = process.env): void {
  const log = createLogger('sessionpage/sandbox-report')
  setSessionLaunchReporter((sessionId, sandboxed) => {
    // Grows with every start here, so a report overtaken by a later start's is dropped.
    const launchSeq = Date.now()
    void (async () => {
      // A side chat has no identity of its own: it runs as its source, sandboxed as that one is.
      const agentUserId = (await localAgentForSession(sessionId, env))?.gugu_user_id
      if (!agentUserId) return
      // A newborn agent's row may still be on its way.
      await awaitSessionpageCloudIdentity(agentUserId)
      const [auth, deviceId] = await Promise.all([deps.getAuth(), deps.resolveDeviceId()])
      if (!auth || !deviceId) throw new Error(auth ? 'this computer has no device id' : 'not signed in')
      const identity = makeIdentityClient(auth.accessToken)
      await orWithoutSandboxRule(() => identity,
        () => rpcData(identity.rpc('report_agent_sandbox', { p_agent_user_id: agentUserId, p_device_id: deviceId, p_launch_seq: launchSeq, p_sandboxed: sandboxed })),
        async () => null)
    })().catch((error: unknown) => log.warn({ sessionId, sandboxed, error: String(error) }, 'could not report whether this agent runs in the sandbox'))
  })
}
