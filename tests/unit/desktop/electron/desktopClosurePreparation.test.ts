import { expect, it, vi } from 'vitest'
import { createDesktopClosureService } from '../../../../apps/desktop/electron/account-closure/service'

it('allows an owner switch during drain and rejects the previous owner’s preparation afterwards', async () => {
  const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const nextOwner = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  let currentOwner = owner
  const started = Promise.withResolvers<void>()
  const finishStop = Promise.withResolvers<void>()
  const values = new Map<string, string>()
  const stopOwner = vi.fn(async () => {
    started.resolve()
    await finishStop.promise
  })
  const recheckStopped = vi.fn(async () => {})
  const erase = vi.fn(async () => false)
  const closure = createDesktopClosureService({
    profileBinding: 'fixture-profile',
    currentOwner: async () => currentOwner,
    secrets: {
      getSecret: async (key) => values.get(key) ?? null,
      setSecret: async (key, value) => { values.set(key, value) },
    },
    stopOwner, recheckStopped, steps: [{ name: 'fixture-erase', run: erase }], retained: async () => [],
  })
  const scope = { ownerId: owner, localOperationId: 'fixture-preparation' }
  await closure.native.receipt.put(scope, 'fixture-receipt')
  const preparing = closure.prepare(scope).catch((error: unknown) => error)
  try {
    await started.promise
    await closure.underAuth(async () => { currentOwner = nextOwner })
    finishStop.resolve()
    expect(await preparing).toMatchObject({ code: 'wrong_local_owner' })
    expect(stopOwner).toHaveBeenCalledExactlyOnceWith(owner)
    expect(recheckStopped).not.toHaveBeenCalled()
    expect(erase).not.toHaveBeenCalled()
    await expect(closure.isSealed(owner)).resolves.toBe(true)
    await expect(closure.isPaused(nextOwner)).resolves.toBe(false)
  } finally {
    finishStop.resolve()
    await preparing
  }
})
