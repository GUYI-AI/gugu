import { HarnessStartupError } from '@gugu/session-core/agents/plugins'
import { expect, it } from 'vitest'
import { currentAgentPolicy, installAgentPolicy, requiresIsolation } from '../../../apps/desktop/edition-api/lib/agentPolicy'

it('has no rules without an edition that holds some', async () => {
  installAgentPolicy(undefined)
  expect(await requiresIsolation()).toBe(false)
  expect(await currentAgentPolicy()).toBeUndefined()
})

it('takes what the edition holds now for each start', async () => {
  let sandbox = false
  installAgentPolicy({ follow: () => {}, current: () => ({ accountId: 'me', sandbox, deniedPrograms: [], integrations: null }) })
  expect(await requiresIsolation()).toBe(false)
  sandbox = true
  expect(await requiresIsolation()).toBe(true)
})

it('says the edition’s own words when a start must wait', async () => {
  installAgentPolicy({ follow: () => {}, current: () => { throw new Error('Read the rules first.') } })
  const refused = await requiresIsolation().catch((error: unknown) => error)
  expect(refused).toBeInstanceOf(HarnessStartupError)
  expect(refused).toMatchObject({ message: 'Read the rules first.' })
})
