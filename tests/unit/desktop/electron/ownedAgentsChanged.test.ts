import { describe, expect, it, vi } from 'vitest'
import { createOwnedAgentsChanged } from '../../../../apps/desktop/electron/sessionpage/owned-agents-changed'

const auth = { userId: 'me', accessToken: 'token' }
function changed(tellAccountProcess: ((removed: boolean) => Promise<unknown>) | null) {
  const here = { endRemovedSessions: vi.fn(), adoptCloudSessionNames: vi.fn(async () => {}), refreshNamingFacts: vi.fn() }
  return { here, tell: createOwnedAgentsChanged({ tellAccountProcess, ...here, readAuth: async () => auth as never }) }
}

describe('one of my agents changed in the cloud', () => {
  it('is acted on where the sessions are: a removed one ends, names and numbers are read again', async () => {
    const { here, tell } = changed(null)
    await tell(false)
    expect(here.endRemovedSessions).not.toHaveBeenCalled()
    expect(here.adoptCloudSessionNames).toHaveBeenCalledOnce()
    expect(here.refreshNamingFacts).toHaveBeenCalledExactlyOnceWith(auth)
    await tell(true)
    expect(here.endRemovedSessions).toHaveBeenCalledOnce()
  })

  it('is passed on whole, and only passed on, by a window whose account has its own process', async () => {
    const told = vi.fn(async (_removed: boolean) => undefined), { here, tell } = changed(told)
    await tell(true)
    await tell(false)
    expect(told.mock.calls).toEqual([[true], [false]])
    for (const act of Object.values(here)) expect(act).not.toHaveBeenCalled()
  })

  it('says so when the account\'s process could not be told', async () => {
    const { tell } = changed(async () => { throw new Error('No local App account') })
    await expect(tell(true)).rejects.toThrow('No local App account')
  })
})
