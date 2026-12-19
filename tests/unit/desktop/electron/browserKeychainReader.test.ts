import { describe, expect, it, vi } from 'vitest'
import { NativeCallError, type MacHelperClient } from '../../../../apps/desktop/electron/device-actions/native/mac-helper-client'

const SECRET = 'sentinel-Safe-Storage-2b81'

function helper(call: MacHelperClient['call']): MacHelperClient {
  return { available: () => ({ ok: true }), call, dispose: () => {} }
}

async function freshReader() {
  vi.resetModules()
  return import('../../../../apps/desktop/electron/session/main/core/browser/browser-keychain-reader')
}

describe('reading a browser Safe Storage secret through the Mac helper', () => {
  it('asks the helper for that one item and hands back its secret', async () => {
    const reader = await freshReader()
    const call = vi.fn(async () => ({ password: SECRET })) as unknown as MacHelperClient['call']
    reader.provideBrowserKeychainHelper(() => helper(call))
    await expect(reader.readKeychainThroughHelper({ service: 'Chrome Safe Storage', account: 'Chrome', timeoutMs: 120_000 }))
      .resolves.toEqual({ ok: true, password: SECRET })
    expect(call).toHaveBeenCalledWith('keychain.genericPassword', { service: 'Chrome Safe Storage', account: 'Chrome' }, { timeoutMs: 120_000 })
  })

  it('reports a refusal with its code, so the import can say the keychain said no', async () => {
    const reader = await freshReader()
    reader.provideBrowserKeychainHelper(() => helper(async () => {
      throw new NativeCallError('denied', 'macOS did not allow reading Chrome Safe Storage from the keychain')
    }))
    const read = await reader.readKeychainThroughHelper({ service: 'Chrome Safe Storage', account: 'Chrome' })
    expect(read).toEqual({ ok: false, error: 'denied: macOS did not allow reading Chrome Safe Storage from the keychain' })
  })

  it('fails loudly without a helper instead of falling back to the security tool', async () => {
    const reader = await freshReader()
    const read = await reader.readKeychainThroughHelper({ service: 'Chrome Safe Storage', account: 'Chrome' })
    expect(read.ok).toBe(false)
    reader.provideBrowserKeychainHelper(() => ({ available: () => ({ ok: false, message: 'no helper here' }), call: vi.fn(), dispose: () => {} }))
    await expect(reader.readKeychainThroughHelper({ service: 'Chrome Safe Storage', account: 'Chrome' }))
      .resolves.toEqual({ ok: false, error: 'no helper here' })
  })

  it('is provided once', async () => {
    const reader = await freshReader()
    reader.provideBrowserKeychainHelper(() => null)
    expect(() => reader.provideBrowserKeychainHelper(() => null)).toThrow(/already provided/)
  })
})
