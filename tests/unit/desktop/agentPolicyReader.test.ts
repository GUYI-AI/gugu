import { HarnessStartupError } from '@gugu/session-core/agents/plugins'
import { expect, it, vi } from 'vitest'
import { currentAgentPolicy, installAgentPolicy, requiresIsolation } from '../../../apps/desktop/edition-api/lib/agentPolicy'

const auth = { userId: 'me', accessToken: 'token' }
const signIn = (getAuth: () => Promise<typeof auth | null>) => () => ({ getAuth })

it('reads no account without an edition that has rules', async () => {
  const getAuth = vi.fn(async () => auth)
  installAgentPolicy(signIn(getAuth), undefined)
  expect(await requiresIsolation()).toBe(false)
  expect(getAuth).not.toHaveBeenCalled()
})

it('starts as before while the sign-in is renewed, when no rules hold', async () => {
  const load = vi.fn(async () => undefined)
  installAgentPolicy(signIn(async () => { throw new Error('not renewed yet') }), load)
  expect(await requiresIsolation()).toBe(false)
  installAgentPolicy(signIn(async () => null), load)
  expect(await requiresIsolation()).toBe(false)
  expect(load.mock.calls).toEqual([[null], [null]])
})

it('says the edition’s own words when a start must wait', async () => {
  installAgentPolicy(signIn(async () => auth), async () => { throw new Error('Read the rules first.') })
  const refused = await requiresIsolation().catch((error: unknown) => error)
  expect(refused).toBeInstanceOf(HarnessStartupError)
  expect(refused).toMatchObject({ message: 'Read the rules first.' })
  await expect(currentAgentPolicy()).rejects.toThrow('Read the rules first.')
})
