import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'

type HeldSession = { id: string; projectId: string; runtime: 'acp' | 'tui'; providerSessionState?: 'missing' }

function loadSessionControls() {
  const cancelTurn = vi.fn().mockResolvedValue({ success: true })
  const announceSession = vi.fn().mockResolvedValue({ delivered: true })
  const ledger = { mark: vi.fn(), settle: vi.fn() }
  const getSessions = vi.fn<() => Promise<HeldSession[]>>().mockResolvedValue([])
  const globals = {
    getSessions,
    getAcpRuntimeClient: vi.fn(async () => ({ cancelTurn })),
    peekAcpRuntimeClient: vi.fn<() => Promise<{ announceSession: typeof announceSession } | null>>().mockResolvedValue(null),
    interruptTuiTurn: vi.fn(async (_session: HeldSession) => true),
    createStageLedger: vi.fn(() => ledger),
    sessionService: { ensureSessionMounted: vi.fn(async (_id: string) => {}) },
    hydrateSession: vi.fn(async (_project: string, _session: string) => {}),
  }
  const boot = readFileSync(new URL('../../../../apps/desktop/electron/session/main/embedded-boot.ts', import.meta.url), 'utf8')
  const start = boot.indexOf('const SESSION_WAKE_BUDGET_MS')
  const wakeEnd = boot.indexOf('// `reloadEmdashSession`', start)
  const announce = boot.indexOf('export async function announceEmdashSession(', wakeEnd)
  const end = boot.indexOf('export { applyEmdashSessionModelSelection }', announce)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(wakeEnd).toBeGreaterThan(start)
  expect(announce).toBeGreaterThan(wakeEnd)
  expect(end).toBeGreaterThan(announce)
  const { outputText } = ts.transpileModule(boot.slice(start, wakeEnd) + boot.slice(announce, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const host = runInNewContext(`${outputText}\nexports`, { ...globals, exports: {} }) as {
    cancelEmdashTurn: (id: string) => Promise<boolean>
    ensureEmdashSession: (id: string) => Promise<void>
    announceEmdashSession: (input: { sessionId: string; caption: string }) => Promise<{ delivered: boolean }>
  }
  return { host, ledger, cancelTurn, announceSession, ...globals }
}

const tui: HeldSession = { id: 'tui', projectId: 'project', runtime: 'tui' }
const acp: HeldSession = { id: 'acp', projectId: 'project', runtime: 'acp' }

describe('embedded host session controls', () => {
  it('cancels only a stored session through its owning runtime and surfaces ACP refusal', async () => {
    const f = loadSessionControls()
    f.getSessions.mockResolvedValue([tui, acp])
    await expect(f.host.cancelEmdashTurn('absent')).resolves.toBe(false)
    expect(f.getAcpRuntimeClient).not.toHaveBeenCalled()
    expect(f.interruptTuiTurn).not.toHaveBeenCalled()
    await expect(f.host.cancelEmdashTurn('tui')).resolves.toBe(true)
    expect(f.interruptTuiTurn).toHaveBeenCalledExactlyOnceWith(tui)
    await expect(f.host.cancelEmdashTurn('acp')).resolves.toBe(true)
    expect(f.cancelTurn).toHaveBeenCalledExactlyOnceWith({ sessionId: 'acp' })
    f.cancelTurn.mockResolvedValueOnce({ success: false, error: { type: 'stopped' } })
    await expect(f.host.cancelEmdashTurn('acp')).rejects.toThrow('cancel turn failed for acp: stopped')
  })

  it('mounts a known TUI session before reusing its provider session and records each stage', async () => {
    const f = loadSessionControls()
    f.getSessions.mockResolvedValue([tui])
    await f.host.ensureEmdashSession('tui')
    expect(f.createStageLedger).toHaveBeenCalledWith(expect.objectContaining({ budgetMs: 30_000, fields: { sessionId: 'tui' } }))
    expect(f.sessionService.ensureSessionMounted).toHaveBeenCalledBefore(f.hydrateSession)
    expect(f.sessionService.ensureSessionMounted).toHaveBeenCalledExactlyOnceWith('tui')
    expect(f.hydrateSession).toHaveBeenCalledExactlyOnceWith('project', 'tui')
    expect(f.getSessions).toHaveBeenCalledTimes(2)
    expect(f.ledger.mark.mock.calls).toEqual([['session-resolved'], ['session-mounted'], ['tui-start-returned']])
    expect(f.ledger.settle).toHaveBeenCalledExactlyOnceWith({ outcome: 'reopened' })
  })

  it('leaves ACP startup to session life and refuses a TUI that loses its provider session', async () => {
    const f = loadSessionControls()
    f.getSessions.mockResolvedValue([acp])
    await expect(f.host.ensureEmdashSession('acp')).rejects.toThrow('is started by session-life')
    expect(f.getAcpRuntimeClient).not.toHaveBeenCalled()
    expect(f.sessionService.ensureSessionMounted).not.toHaveBeenCalled()
    f.getSessions.mockResolvedValueOnce([tui]).mockResolvedValueOnce([{ ...tui, providerSessionState: 'missing' }])
    await expect(f.host.ensureEmdashSession('tui')).rejects.toThrow('could not resume its provider session')
    expect(f.ledger.settle.mock.calls).toEqual([[{ outcome: 'failed' }], [{ outcome: 'failed' }]])
  })

  it('passes announcements to the live ACP runtime without starting it for a notification', async () => {
    const f = loadSessionControls()
    const input = { sessionId: 'acp', caption: 'ready' }
    await expect(f.host.announceEmdashSession(input)).resolves.toEqual({ delivered: false })
    f.peekAcpRuntimeClient.mockResolvedValueOnce({ announceSession: f.announceSession })
    await expect(f.host.announceEmdashSession(input)).resolves.toEqual({ delivered: true })
    expect(f.announceSession).toHaveBeenCalledExactlyOnceWith(input)
    expect(f.getAcpRuntimeClient).not.toHaveBeenCalled()
  })
})
