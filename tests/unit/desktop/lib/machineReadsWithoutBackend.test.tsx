// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { sessionCreateModels, sessionCreateOptions } from '../../../../apps/desktop/src/lib/agentModelReplicas'
import { creationSkills } from '../../../../apps/desktop/src/components/session-watch/create-skills-read'
import { phoneSessionSkills } from '../../../../apps/desktop/src/mobile/local-agent/phoneSessionSkills'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { followRendererSession, replica, useReplica } from '../../../../apps/desktop/src/lib/replica'
import { createReactHarness } from '../../../support/testHarness'

/** A machine has its own line (ssh, this phone's own host): the backend out of reach is no reason not to ask it. */
const asked = vi.hoisted(() => [] as string[])
vi.mock('../../../../apps/desktop/src/mobile/local-agent/phoneHostRpc', () => ({
  invokePhoneHost: async (_deviceId: string, channel: string) => { asked.push(channel); throw new Error('the machine says no') },
}))
vi.mock('../../../../apps/desktop/src/components/session-watch/sessionpage-rpc', async (original) => ({ ...await original<object>(),
  machineRpc: () => ({ sessionTimeline: { sessionCreateSkills: async () => { asked.push('sessionCreateSkills'); return { ok: true, value: { skills: [] } } } } }) }))

beforeEach(() => { asked.length = 0; followRendererSession('SIGNED_IN', 'owner'); link.os(false) })
afterEach(() => { link.os(true); followRendererSession('SIGNED_OUT', null) })

it('asks the machine while the backend is out of reach', async () => {
  await Promise.allSettled([
    sessionCreateOptions.fetch('phone-1', 'phone'), sessionCreateModels.fetch('phone-1', 'codex', null, null, 'phone'),
    phoneSessionSkills.fetch('phone-1', 'session-1'), creationSkills.fetch('machine-1', 'codex', null),
  ])
  expect(asked.toSorted()).toEqual(['sessionCreateSkills', 'sessionTimeline.phoneSkillsGet', 'sessionTimeline.sessionCreateModels', 'sessionTimeline.sessionCreateOptions'])
})

it('with no subject nothing of the model is asked about one', async () => {
  const model = replica({ name: 'testNoSubject', scope: 'account', keep: (id: string) => id.length, networkMode: (id: string) => (id.startsWith('m') ? 'always' : 'online'), read: async (_owner: string, id: string) => id })
  const harness = createReactHarness()
  const Panel = ({ id }: { id: string | null }) => { const reading = useReplica(model, id === null ? null : [id]); return <p>{reading.state === 'value' ? reading.value : reading.state}</p> }
  await harness.render(<Panel id={null} />)
  expect(harness.container.textContent).toBe('unknown')
  await harness.render(<Panel id="m1" />)
  await vi.waitFor(() => expect(harness.container.textContent).toBe('m1'))
  harness.cleanup()
})
