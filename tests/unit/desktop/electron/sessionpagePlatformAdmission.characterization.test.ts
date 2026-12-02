import { describe, expect, it, vi } from 'vitest'
import {
  SessionpagePlatformRecoveryCoordinator,
  type SessionpagePlatformRecoveryTarget,
} from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-recovery'

const target: SessionpagePlatformRecoveryTarget = {
  sessionId: 'fixture-session',
  projectId: 'fixture-project',
  providerId: 'claude',
  surface: 'tui',
  credentialGeneration: 'generation-1',
}

describe('platform recovery admission', () => {
  it('treats a session without a recovery target as ready', async () => {
    const isExpired = vi.fn(() => true)
    const reopen = vi.fn(async () => {})
    const coordinator = new SessionpagePlatformRecoveryCoordinator({
      resolveTarget: () => null,
      isExpired,
      reopen,
    })

    await expect(coordinator.ensureReady(target.sessionId)).resolves.toEqual({ status: 'ready' })
    expect(coordinator.stateFor(target.sessionId)).toBeNull()
    expect(isExpired).not.toHaveBeenCalled()
    expect(reopen).not.toHaveBeenCalled()
  })

  it('forgets an expired target when its credential generation has been released', async () => {
    let generation: string | null = 'generation-1'
    const isExpired = vi.fn(() => true)
    const reopen = vi.fn(async () => {})
    const coordinator = new SessionpagePlatformRecoveryCoordinator({
      resolveTarget: () => target,
      currentGeneration: () => generation,
      isExpired,
      reopen,
    })
    coordinator.markExpired(target)
    expect(coordinator.stateFor(target.sessionId)?.status).toBe('expired')
    generation = null

    await expect(coordinator.ensureReady(target.sessionId)).resolves.toEqual({
      status: 'failed',
      error: 'platform credential recovery target was released',
    })
    expect(coordinator.stateFor(target.sessionId)).toBeNull()
    expect(isExpired).not.toHaveBeenCalled()
    expect(reopen).not.toHaveBeenCalled()
  })

  it('publishes a failure for a provider that does not support recovery', async () => {
    const isExpired = vi.fn(() => true)
    const reopen = vi.fn(async () => {})
    const coordinator = new SessionpagePlatformRecoveryCoordinator({
      resolveTarget: () => target,
      currentGeneration: () => 'generation-1',
      credentialLifecycleFor: () => ({
        delivery: 'process-config',
        originalProcessRefresh: 'unsupported',
        recovery: 'none',
        inferenceOwner: 'serve-process-descendants',
        reopenEntry: 'host-session-reload',
        sourceChangeSession: 'preserve',
      }),
      isExpired,
      reopen,
    })
    const error = 'credential recovery is unsupported for claude/tui'

    await expect(coordinator.ensureReady(target.sessionId)).resolves.toEqual({ status: 'failed', error })
    expect(coordinator.stateFor(target.sessionId)).toMatchObject({ status: 'failed', error })
    expect(isExpired).not.toHaveBeenCalled()
    expect(reopen).not.toHaveBeenCalled()
  })
})
