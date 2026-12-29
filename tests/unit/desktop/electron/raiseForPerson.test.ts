import { afterEach, describe, expect, it, vi } from 'vitest'

const idle = vi.hoisted(() => ({ seconds: 0 }))
vi.mock('electron', () => ({ powerMonitor: { getSystemIdleTime: () => idle.seconds } }))

const { IN_USE_IDLE_SECONDS, raiseForPerson } = await import('../../../../apps/desktop/electron/raise-for-person')

const hooked = globalThis as { __guguConsentInUseForTest?: { idleSeconds: number; raised: string[] } }
afterEach(() => { vi.unstubAllEnvs(); delete hooked.__guguConsentInUseForTest })

describe('an agent’s ask comes in front of the person only while they are at this computer (D-31)', () => {
  it('reads how long the computer has had no input', () => {
    idle.seconds = IN_USE_IDLE_SECONDS - 1
    expect(raiseForPerson('r1')).toBe(true)
    idle.seconds = IN_USE_IDLE_SECONDS
    expect(raiseForPerson('r1')).toBe(false)
  })

  it('a rig’s hook gives the reading and records the raise instead of doing it', () => {
    vi.stubEnv('GUGU_SESSION_TEST_HOOKS', '1')
    idle.seconds = 999
    const hook = hooked.__guguConsentInUseForTest = { idleSeconds: 0, raised: [] as string[] }
    expect(raiseForPerson('r2')).toBe(false)
    hook.idleSeconds = IN_USE_IDLE_SECONDS
    expect(raiseForPerson('r3')).toBe(false)
    expect(hook.raised).toEqual(['r2'])
  })
})
