import { describe, expect, it, vi } from 'vitest'
import { runAgentHome } from '../../../../apps/desktop/electron/server/agent-home-cli'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))

describe('gugu-server agent-home in the China build', () => {
  it.each(['import', 'skip'])('has no %s command', async (action) => {
    const written: string[] = []
    const stream = { write: (text: string) => written.push(text) > 0 } as unknown as NodeJS.WritableStream
    const call = vi.fn()
    expect(await runAgentHome([action, 'codex'], { stdout: stream, stderr: stream }, { account: () => null, call })).toBe(2)
    expect(written.join('')).toBe('Usage: gugu-server agent-home status\n')
    expect(call).not.toHaveBeenCalled()
  })
})
