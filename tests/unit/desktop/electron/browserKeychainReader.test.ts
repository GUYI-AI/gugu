import { describe, expect, it, vi } from 'vitest'
import { NativeCallError, type MacHelperClient } from '../../../../apps/desktop/electron/device-actions/native/mac-helper-client'

const SECRET = 'sentinel-Safe-Storage-2b81'
const ITEM = { service: 'Chrome Safe Storage', account: 'Chrome' }

function helper(call: MacHelperClient['call']): MacHelperClient {
  return { available: () => ({ ok: true }), call, dispose: () => {} }
}

async function freshReader() {
  vi.resetModules()
  return import('../../../../apps/desktop/electron/session/main/core/browser/browser-keychain-reader')
}

describe('reading a browser Safe Storage secret through the Mac helper', () => {
  it('asks the helper for that one item, waits up to 10 minutes for the person, and hands back its secret', async () => {
    const reader = await freshReader()
    const call = vi.fn(async () => ({ password: SECRET })) as unknown as MacHelperClient['call']
    reader.provideBrowserKeychainHelper(() => helper(call))
    const cancel = new AbortController()
    const reads = reader.keychainReads(cancel.signal)
    await expect(reads.read(ITEM)).resolves.toEqual({ ok: true, password: SECRET })
    expect(reader.KEYCHAIN_AUTHORIZATION_LIMIT_MS).toBe(600_000)
    expect(call).toHaveBeenCalledWith('keychain.genericPassword', ITEM, { signal: cancel.signal, timeoutMs: 600_000 })
    expect(reads.ended).toBeNull()
  })

  it('says it is waiting while the read is out, and nothing after', async () => {
    const reader = await freshReader()
    let answer!: (value: unknown) => void
    reader.provideBrowserKeychainHelper(() => helper((() => new Promise(resolve => { answer = resolve as (value: unknown) => void })) as MacHelperClient['call']))
    const reads = reader.keychainReads(new AbortController().signal)
    const read = reads.read(ITEM)
    expect(reads.waiting).toBe(true)
    answer({ password: SECRET })
    await read
    expect(reads.waiting).toBe(false)
  })

  it('reports a refusal with its code, so the import can say the keychain said no', async () => {
    const reader = await freshReader()
    reader.provideBrowserKeychainHelper(() => helper(async () => {
      throw new NativeCallError('denied', 'macOS did not allow reading Chrome Safe Storage from the keychain')
    }))
    const reads = reader.keychainReads(new AbortController().signal)
    await expect(reads.read(ITEM)).resolves.toEqual({ ok: false, error: 'denied: macOS did not allow reading Chrome Safe Storage from the keychain' })
    expect(reads.ended).toBeNull()
  })

  it('ends as "authorization not completed" at the limit, not as a refusal', async () => {
    const reader = await freshReader()
    reader.provideBrowserKeychainHelper(() => helper(async () => { throw new NativeCallError('timeout', 'keychain.genericPassword 超过 600 秒没回') }))
    const reads = reader.keychainReads(new AbortController().signal)
    expect((await reads.read(ITEM)).ok).toBe(false)
    expect(reads.ended).toBe('timeout')
  })

  it('ends as cancelled when the person cancels while the dialogs wait', async () => {
    const reader = await freshReader()
    reader.provideBrowserKeychainHelper(() => helper(((_method: string, _params: unknown, options?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new NativeCallError('execution_failed', '已取消'))))) as MacHelperClient['call']))
    const cancel = new AbortController()
    const reads = reader.keychainReads(cancel.signal)
    const read = reads.read(ITEM)
    cancel.abort()
    expect((await read).ok).toBe(false)
    expect(reads.ended).toBe('cancelled')
    expect(reads.waiting).toBe(false)
  })

  it('fails loudly without a helper instead of falling back to the security tool', async () => {
    const reader = await freshReader()
    const reads = reader.keychainReads(new AbortController().signal)
    expect((await reads.read(ITEM)).ok).toBe(false)
    reader.provideBrowserKeychainHelper(() => ({ available: () => ({ ok: false, message: 'no helper here' }), call: vi.fn(), dispose: () => {} }))
    await expect(reads.read(ITEM)).resolves.toEqual({ ok: false, error: 'no helper here' })
  })

  it('is provided once', async () => {
    const reader = await freshReader()
    reader.provideBrowserKeychainHelper(() => null)
    expect(() => reader.provideBrowserKeychainHelper(() => null)).toThrow(/already provided/)
  })
})
