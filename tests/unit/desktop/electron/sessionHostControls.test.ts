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
  const source = readFileSync(new URL('../../../../apps/desktop/electron/session/main/core/sessions/host-session-controls.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const host = runInNewContext(`${outputText}\nexports.createHostSessionControls(options)`, { options: globals, exports: {} }) as {
    cancelSessionTurn: (id: string, personStop?: true, turnId?: string) => Promise<{ cancelled: boolean; alreadyEnded?: true }>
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
    await expect(f.host.cancelSessionTurn('absent')).resolves.toEqual({ cancelled: false })
    expect(f.getAcpRuntimeClient).not.toHaveBeenCalled()
    expect(f.interruptTuiTurn).not.toHaveBeenCalled()
    await expect(f.host.cancelSessionTurn('tui')).resolves.toEqual({ cancelled: true })
    expect(f.interruptTuiTurn).toHaveBeenCalledExactlyOnceWith(tui)
    await expect(f.host.cancelSessionTurn('acp')).resolves.toEqual({ cancelled: true })
    expect(f.cancelTurn).toHaveBeenCalledExactlyOnceWith({ sessionId: 'acp' })
    f.cancelTurn.mockResolvedValueOnce({ success: false, error: { type: 'stopped' } })
    await expect(f.host.cancelSessionTurn('acp')).rejects.toThrow('cancel turn failed for acp: stopped')
  })

  it('preserves an ended ACP turn and never interrupts a TUI for a targeted stop', async () => {
    const f = loadSessionControls()
    f.getSessions.mockResolvedValue([tui, acp])
    f.cancelTurn.mockResolvedValueOnce({ success: true, data: { alreadyEnded: true } })
    await expect(f.host.cancelSessionTurn('acp', true, 'acp:1')).resolves.toEqual({ cancelled: false, alreadyEnded: true })
    expect(f.cancelTurn).toHaveBeenCalledExactlyOnceWith({ sessionId: 'acp', personStop: true, turnId: 'acp:1' })
    await expect(f.host.cancelSessionTurn('acp', true, 'acp:2')).resolves.toEqual({ cancelled: true })
    await expect(f.host.cancelSessionTurn('tui', true, 'tui:1')).resolves.toEqual({ cancelled: false })
    expect(f.interruptTuiTurn).not.toHaveBeenCalled()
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
