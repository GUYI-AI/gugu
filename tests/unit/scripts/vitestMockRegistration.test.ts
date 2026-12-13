import { expect, it, vi } from 'vitest'

// patches/vitest@4.1.10.patch backports vitest 5.1.0's mock registration: an import takes the queued vi.mock / vi.doMock
// calls before it awaits their resolution, and every import that starts meanwhile waits for that same registration.
// Before it, the queue was emptied only after the await: a mock queued meanwhile was dropped (this case), and an import
// that started meanwhile registered the queue a second time, so the module mocked by one factory came out as two
// instances: the test configured one, the code under test called the other (octokit-provider.test.ts on the Mac CI).
it('keeps a mock queued while an import is still registering the mocks before it', async () => {
  vi.doMock('./fixtures/vitest-mock-queue/first', () => ({ name: 'mocked-first' }))
  const first = import('./fixtures/vitest-mock-queue/first')
  // The import above is now resolving the first mock's path.
  await new Promise((resolve) => setImmediate(resolve))
  vi.doMock('./fixtures/vitest-mock-queue/second', () => ({ name: 'mocked-second' }))

  expect((await first).name).toBe('mocked-first')
  expect((await import('./fixtures/vitest-mock-queue/second')).name).toBe('mocked-second')
})
