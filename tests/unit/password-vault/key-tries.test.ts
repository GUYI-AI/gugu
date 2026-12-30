import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { VaultKeyProtector } from '../../../apps/desktop/electron/password-vault/contracts'

const MINUTE = 60_000
let folder = '', file = ''
beforeEach(async () => { folder = await mkdtemp(join(await realpath(tmpdir()), 'gugu-key-tries-')); file = join(folder, 'tries.json'); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T00:00:00Z') }) })
afterEach(async () => { vi.useRealTimers(); await rm(folder, { recursive: true, force: true }) })
/** Gugu starts: what the last run only had in its memory is gone. */
async function start() {
  vi.resetModules()
  const { KeyTries } = await import('../../../apps/desktop/electron/password-vault/key-tries'), { VaultError } = await import('../../../apps/desktop/electron/password-vault/contracts')
  const tries = new KeyTries(file), fails = (code: ConstructorParameters<typeof VaultError>[0] = 'CANNOT_UNLOCK') => tries.count(async () => { throw new VaultError(code) }).catch((error: { code: string }) => error.code)
  const keys = tries.watch({ verifyPerson: async () => {}, wrap: async () => 'wrapped', unwrap: async () => Buffer.alloc(32) })
  return { tries, keys, fails, lost: () => tries.lost(), opens: () => tries.count(async () => 'opened') }
}
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE)

describe('a key counts as lost', () => {
  it('after three tries over ten minutes, one of them after a restart', async () => {
    let run = await start()
    expect(await run.fails()).toBe('CANNOT_UNLOCK'); later(6); await run.fails(); expect(await run.lost()).toBe(false)
    run = await start(); expect(await run.lost()).toBe(false)
    later(4); await run.fails(); expect(await run.lost()).toBe(true)
    // It is about the try just made: not before the next start tried, nor where that failed for something else.
    run = await start(); expect(await run.lost()).toBe(false); await run.fails(); expect(await run.lost()).toBe(true)
    await run.fails('STORAGE_FAILED'); expect(await run.lost()).toBe(false); await run.fails(); expect(await run.lost()).toBe(true)
  })
  it.each([
    ['never started again', 5, 30, false], ['all within ten minutes', 2, 8, true], ['only two tries', 1, 30, true],
  ])('❌ %s', async (_case, first, minutes, restart) => {
    let run = await start()
    for (let i = 0; i < first; i++) { await run.fails(); later(0.5) }
    if (restart) run = await start()
    later(minutes); await run.fails()
    expect(await run.lost()).toBe(false)
  })
  it('❌ by asking many times at once: the page, the list and the sync are one try', async () => {
    let run = await start(); for (let i = 0; i < 9; i++) await run.fails()
    run = await start(); later(30); for (let i = 0; i < 9; i++) await run.fails(); expect(await run.lost()).toBe(false)
    later(0.05); await run.fails(); expect(await run.lost()).toBe(false)
    later(1); await run.fails(); expect(await run.lost()).toBe(true)
  })
  it('❌ once it opened: everything before is forgotten', async () => {
    let run = await start(); await run.fails(); later(20); await run.fails(); await run.fails()
    run = await start(); expect(await run.opens()).toBe('opened'); await run.fails()
    expect(await run.lost()).toBe(false); expect(await readdir(folder)).toEqual(['tries.json'])
    await run.opens(); expect(await readdir(folder)).toEqual([])
  })
  it('❌ once another key is in its place', async () => {
    let run = await start(); await run.fails(); later(1); await run.fails(); later(20)
    run = await start(); await run.fails(); expect(await run.lost()).toBe(true)
    await run.keys.wrap(Buffer.alloc(32), 'b'); expect(await run.lost()).toBe(false); expect(await readdir(folder)).toEqual([])
  })
  it('watching keys adds nothing that they cannot do', async () => {
    const { tries } = await start(), wrap = async () => 'wrapped', unwrap = async () => Buffer.alloc(32), verifyPerson = async () => {}
    expect(Object.keys(tries.watch({ wrap, unwrap } as unknown as VaultKeyProtector)).sort()).toEqual(['unwrap', 'wrap'])
    expect(tries.watch({ wrap, unwrap, verifyPerson }).verifyPerson).toBe(verifyPerson)
  })
  it('❌ while the key store is not there: a new key could not be kept either', async () => {
    let run = await start(); await run.fails('SYSTEM_STORAGE_UNAVAILABLE'); later(20)
    run = await start(); for (let i = 0; i < 5; i++) await run.fails('SYSTEM_STORAGE_UNAVAILABLE')
    expect(await run.lost()).toBe(false); expect(await readdir(folder)).toEqual([])
  })
  it('begins again where its own file cannot be read or is from the future', async () => {
    for (const text of ['{', JSON.stringify({ since: Date.now() + 60 * MINUTE, last: Date.now() + 90 * MINUTE, run: 'x', restarted: false, tries: 9 })]) {
      await writeFile(file, text); const run = await start(); await run.fails(); expect(await run.lost()).toBe(false)
    }
  })
})
