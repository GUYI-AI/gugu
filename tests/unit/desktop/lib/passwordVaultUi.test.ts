// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installPasswordVaultUi } from '@/lib/diagnostics/passwordVaultUi'
import { replicaAccount } from '@/lib/replica'

afterEach(() => { delete window.passwordVaultHost; delete window.passwordVaultBeta })

describe('the vault every page surface asks', () => {
  it('names, with each command, the account this page shows (the replica\'s), so the window answers only for that one', async () => {
    const invoke = vi.fn(async () => ({ ok: false as const, code: 'UNAVAILABLE' })), subscribe = vi.fn(() => () => undefined)
    window.passwordVaultHost = { invoke, subscribe }
    installPasswordVaultUi()
    await window.passwordVaultBeta!.invoke({ type: 'snapshot' })
    expect(invoke).toHaveBeenCalledExactlyOnceWith(replicaAccount().id, { type: 'snapshot' })
    const listener = () => undefined
    window.passwordVaultBeta!.subscribe(listener)
    expect(subscribe).toHaveBeenCalledExactlyOnceWith(listener)
  })
})
