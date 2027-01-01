import { describe, expect, it, vi } from 'vitest'

// A computer that has not updated past #7128 still answers with `codexPending` while it checks its Codex sessions.
const list = vi.hoisted(() => vi.fn())
vi.mock('@renderer/lib/ipc', () => ({ rpcOn: () => ({ sessionHistory: { list } }) }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ info: () => {}, warn: () => {}, error: () => {} }) }))

import { locateImportProvider } from './import-providers'

describe('an import source read from an older computer', () => {
  it('holds back only its Codex row while Codex sessions are being checked', async () => {
    list.mockResolvedValue({ countsBySource: { 'claude-code': 3, codex: 2 }, local: { pending: 4, codexPending: 4 } })

    await expect(locateImportProvider('claude-code')!.scan('old')).resolves.toEqual({ count: 3, pending: false })
    await expect(locateImportProvider('codex')!.scan('old')).resolves.toMatchObject({ pending: true, verifying: 4 })
  })
})
