import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

function registerForTest() {
  const parent = { isDestroyed: vi.fn(() => false), webContents: { mainFrame: {} } }
  const state: { window: typeof parent | null } = { window: parent }
  type Handler = (event: { sender: unknown; senderFrame: unknown }, input: unknown) => unknown
  const handle = vi.fn<(channel: string, handler: Handler) => void>()
  const on = vi.fn<(channel: string, listener: () => void) => void>()
  const request = vi.fn(() => ({ ok: true }))
  const close = vi.fn()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/team-payment-host.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const imports: Record<string, unknown> = {
    electron: { ipcMain: { handle }, app: { on } },
    '@gugu/core/cloud/config': { getSupabaseUrl: () => '', getSupabaseAnonKey: () => '' },
    '@gugu/core/shared/egress': { egress: { fetch: vi.fn() } },
    './team-payment-checkout': { createTeamPaymentCheckout: () => ({ request, close }) },
    './team-payment-window': {},
    './lib/logger': {},
    '@gugu/core/shared/ipcError': { handleIpc: (ipc: { handle: (...a: never[]) => void }, channel: never, handler: never) => ipc.handle(channel, handler) },
  }
  const exports = {} as { registerTeamPaymentHost: (deps: {
    auth: () => Promise<null>
    getWindow: () => typeof state.window
    title: () => string
  }) => void }
  runInNewContext(outputText, { exports, require: (id: string) => imports[id] })
  exports.registerTeamPaymentHost({ auth: async () => null, getWindow: () => state.window, title: () => 'Checkout' })
  expect(handle).toHaveBeenCalledOnce()
  expect(on).toHaveBeenCalledOnce()
  expect(handle.mock.calls[0][0]).toBe('team-payment:open')
  expect(on.mock.calls[0][0]).toBe('before-quit')
  return { parent, state, request, close, handler: handle.mock.calls[0][1], quit: on.mock.calls[0][1] }
}

describe('desktop team checkout registration', () => {
  it('accepts a checkout only from the current main window and frame', () => {
    const f = registerForTest()
    const sender = f.parent.webContents
    const event = { sender, senderFrame: sender.mainFrame }
    const input = { teamId: 'fixture-team' }
    const forbidden = { ok: false, error: { code: 'forbidden' } }
    expect(f.handler({ ...event, sender: {} }, input)).toEqual(forbidden)
    expect(f.handler({ ...event, senderFrame: {} }, input)).toEqual(forbidden)
    f.state.window = null
    expect(f.handler(event, input)).toEqual(forbidden)
    f.state.window = f.parent
    f.parent.isDestroyed.mockReturnValueOnce(true)
    expect(f.handler(event, input)).toEqual(forbidden)
    expect(f.request).not.toHaveBeenCalled()
    expect(f.handler(event, input)).toEqual({ ok: true })
    expect(f.request).toHaveBeenCalledWith(input)
  })

  it('closes the checkout on app quit', () => {
    const f = registerForTest()
    expect(f.close).not.toHaveBeenCalled()
    f.quit()
    expect(f.close).toHaveBeenCalledOnce()
  })
})
