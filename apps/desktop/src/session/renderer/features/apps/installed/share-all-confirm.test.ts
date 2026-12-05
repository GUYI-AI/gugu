import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/ownSettings', () => ({ updateOwnSettingsKey: vi.fn(), useOwnUserSetting: vi.fn() }))
const { pickShare } = await import('./share-all-confirm')

function setup(confirmed: boolean, shared = false) {
  const asked: Array<() => void> = []
  const calls = { ask: vi.fn((go: () => void) => { asked.push(go) }), remember: vi.fn(() => Promise.resolve()), share: vi.fn() }
  return { asked, calls, pick: (value: string | undefined) => pickShare(value, { shared, confirmed, ...calls }) }
}

describe('pickShare', () => {
  it('asks before the first All agents and saves nothing until confirmed', () => {
    const { pick, calls } = setup(false)
    pick('all')
    expect(calls.ask).toHaveBeenCalledTimes(1)
    expect(calls.share).not.toHaveBeenCalled()
    expect(calls.remember).not.toHaveBeenCalled()
  })

  it('on confirm remembers the answer, then shares with all agents', async () => {
    const { pick, calls, asked } = setup(false)
    pick('all')
    asked[0]!()
    await vi.waitFor(() => expect(calls.share).toHaveBeenCalledWith(true))
    expect(calls.remember).toHaveBeenCalledTimes(1)
    expect(calls.remember.mock.invocationCallOrder[0]).toBeLessThan(calls.share.mock.invocationCallOrder[0]!)
  })

  it('cancel keeps the switch as it was', () => {
    const { pick, calls } = setup(false)
    pick('all')
    // The dialog closed without confirming: `go` is never called.
    expect(calls.share).not.toHaveBeenCalled()
    expect(calls.remember).not.toHaveBeenCalled()
  })

  it('once confirmed, All agents applies at once', () => {
    const { pick, calls } = setup(true)
    pick('all')
    expect(calls.ask).not.toHaveBeenCalled()
    expect(calls.share).toHaveBeenCalledWith(true)
  })

  it('Only X never asks', () => {
    const { pick, calls } = setup(false, true)
    pick('own')
    expect(calls.ask).not.toHaveBeenCalled()
    expect(calls.share).toHaveBeenCalledWith(false)
  })

  it('pressing the current choice, or clearing it, does nothing', () => {
    const { pick, calls } = setup(false, true)
    pick('all')
    pick(undefined)
    expect(calls.ask).not.toHaveBeenCalled()
    expect(calls.share).not.toHaveBeenCalled()
  })
})
