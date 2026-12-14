// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'

// Keep the page and its installed loader alive across both requests. Distinct local modules
// model a failed import and a restored asset without depending on the ESM error cache.
const entry = vi.hoisted(() => vi.fn())
vi.mock('@shared/extensions/app-runtime-protocol', async original => ({
  ...await original<object>(),
  get APP_RUNTIME_FILES_MODULE() { return entry() },
}))
vi.mock('@/session/app-runtime/create-gugu', () => ({ createGugu: (_host: unknown, loaders: object) => loaders }))

it('retries the files module in the same installed App entry', async () => {
  const page = new JSDOM('', { url: 'https://app.test/' }).window
  vi.stubGlobal('window', Object.assign(page, { __guguHost: {} }))
  try {
    await import('@/session/app-runtime/gugu-entry')
    entry.mockReturnValueOnce("data:text/javascript,throw Error('file module unavailable')").mockReturnValue('data:text/javascript,export const ready = true')
    const load = page.gugu.files as () => Promise<{ ready: boolean }>
    await expect(load()).rejects.toThrow('file module unavailable')
    const next = load()
    await expect(next).resolves.toMatchObject({ ready: true })
    expect(load()).toBe(next)
  } finally { page.close(); vi.unstubAllGlobals() }
})
