import { describe, expect, it, vi } from 'vitest'
import { runAgentHome } from '../../../../apps/desktop/electron/server/agent-home-cli'

vi.mock('@gugu/core/shared/region', () => ({ CN_BUILD: true }))

describe('gugu-server agent-home in the China build', () => {
  it('has no import command', async () => {
    const written: string[] = []
    const stream = { write: (text: string) => written.push(text) > 0 } as unknown as NodeJS.WritableStream
    const call = vi.fn()
    expect(await runAgentHome(['import', 'codex'], { stdout: stream, stderr: stream }, { account: () => null, call })).toBe(2)
    expect(written.join('')).toBe('Usage: gugu-server agent-home status | skip <provider>\n')
    expect(call).not.toHaveBeenCalled()
  })
})
