import { beforeEach, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => {
  const storage = (persistent: boolean) => ({ isPersistent: () => persistent, flushStorageData: vi.fn(), cookies: { flushStore: vi.fn(async () => undefined) } })
  return { storage, heard: new Map<string, (created: unknown) => void>(), window: storage(true) }
})
vi.mock('electron', () => ({
  app: { on: (event: string, listener: (created: unknown) => void) => electron.heard.set(event, listener) },
  session: { defaultSession: electron.window },
}))

let writePageStorage: () => Promise<void>
const open = (persistent = true) => {
  const created = electron.storage(persistent)
  electron.heard.get('session-created')!(created)
  return created
}
beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks();
  ({ writePageStorage } = await import('../../../../apps/desktop/electron/page-storage-on-quit'))
})

it('writes the window, every web page profile and every App, and leaves out what is only in memory', async () => {
  const pages = [open(), open()]
  const preview = open(false)
  await writePageStorage()
  for (const each of [electron.window, ...pages]) {
    expect(each.flushStorageData).toHaveBeenCalledOnce()
    expect(each.cookies.flushStore).toHaveBeenCalledOnce()
  }
  expect(preview.cookies.flushStore).not.toHaveBeenCalled()
})

it('is done only when the cookies are written', async () => {
  const written = Promise.withResolvers<undefined>()
  open().cookies.flushStore.mockReturnValueOnce(written.promise)
  const done = vi.fn()
  const writing = writePageStorage().then(done)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(done).not.toHaveBeenCalled()
  written.resolve(undefined)
  await writing
  expect(done).toHaveBeenCalledOnce()
})

it('writes the others when one cannot be written, and says so', async () => {
  open().cookies.flushStore.mockRejectedValueOnce(new Error('disk full'))
  const slower = Promise.withResolvers<undefined>()
  open().cookies.flushStore.mockReturnValueOnce(slower.promise)
  const settled = vi.fn()
  const writing = writePageStorage().catch(settled)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(settled).not.toHaveBeenCalled()
  slower.resolve(undefined)
  await writing
  expect(settled).toHaveBeenCalledExactlyOnceWith(new Error('disk full'))
})

it('stops waiting after a second for a storage that never answers', async () => {
  vi.useFakeTimers()
  try {
    open().cookies.flushStore.mockReturnValueOnce(new Promise(() => undefined))
    const settled = vi.fn()
    void writePageStorage().catch(settled)
    await vi.advanceTimersByTimeAsync(999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledOnce()
  } finally { vi.useRealTimers() }
})
