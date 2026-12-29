import { expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ error: null })))
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({
  localAgentForSession: async (sessionId: string) => (sessionId === 'side-chat' ? null : { gugu_user_id: 'agent-1' }),
}))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({ makeIdentityClient: () => ({ rpc }) }))
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({ awaitSessionpageCloudIdentity: async () => undefined }))

const { recordSessionSandbox } = await import('../../../../apps/desktop/electron/foundation/session-sandbox')
const { reportAgentSandboxes } = await import('../../../../apps/desktop/electron/sessionpage/agent-sandbox-report')

it('reports how each engine start runs, once its plan is known', async () => {
  reportAgentSandboxes({ getAuth: async () => ({ accessToken: 'token' }) as never, resolveDeviceId: async () => 'device-1' })
  recordSessionSandbox('session', 'starting', {})
  recordSessionSandbox('side-chat', 'open', {})
  recordSessionSandbox('session', 'open', {})
  await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(1))
  expect(rpc).toHaveBeenCalledWith('report_agent_sandbox', {
    p_agent_user_id: 'agent-1', p_device_id: 'device-1', p_launch_seq: expect.any(Number), p_sandboxed: false,
  })
})
