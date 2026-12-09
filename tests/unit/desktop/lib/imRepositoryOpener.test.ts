import { describe, expect, it } from 'vitest'
import { openedImRepository, openImRepositoryNow, provideImRepositoryOpener, type AccountImRepository } from '@/lib/imRepository'

const repositoryOf = (accountId: string) => ({ accountId }) as AccountImRepository

describe('the repository opener readers outside the chat provider use', () => {
  it('hands each account only its own repository, and waits for an account no provider offers yet', async () => {
    const a = repositoryOf('account-a'), b = repositoryOf('account-b')
    const withdrawA = provideImRepositoryOpener('account-a', { open: async () => a, now: () => a })
    let answered: AccountImRepository | null = null
    const readerB = openedImRepository('account-b').then((repository) => { answered = repository })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(answered).toBeNull()
    expect(openImRepositoryNow('account-b')).toBeNull()
    await expect(openedImRepository('account-a')).resolves.toBe(a)

    withdrawA()
    const withdrawB = provideImRepositoryOpener('account-b', { open: async () => b, now: () => b })
    await readerB
    expect(answered).toBe(b)
    expect(openImRepositoryNow('account-a')).toBeNull()
    withdrawB()
  })

  it('opens again on the next call after a failed open', async () => {
    let attempts = 0
    const repository = repositoryOf('account-c')
    const withdraw = provideImRepositoryOpener('account-c', {
      open: async () => { attempts += 1; if (attempts === 1) throw new Error('open failed'); return repository },
      now: () => null,
    })
    await expect(openedImRepository('account-c')).rejects.toThrow('open failed')
    await expect(openedImRepository('account-c')).resolves.toBe(repository)
    withdraw()
  })
})
