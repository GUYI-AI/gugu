// @vitest-environment jsdom
import type { Session } from '@supabase/supabase-js'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock(import('../../../../apps/desktop/src/lib/sessionPublication'), async original => ({
  ...await original(),
  getRendererSession: () => ({ user: { id: 'A' } }) as Session,
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

async function desktop(accountProcessMode: boolean) {
  vi.resetModules()
  const invoke = vi.fn().mockResolvedValue({ ok: false, code: 'closure_unavailable' })
  vi.stubGlobal('electronAPI', {
    accountProcessMode, invoke,
    getLocalDeviceSelfSnapshot: async () => ({
      device_id: 'local', label: 'Desktop', hostname: 'host', platform: 'linux',
      status: 'online', last_seen_at: '2026-01-01T00:00:00Z', capabilities: {},
    }),
  })
  const { commitManualAgentDesiredStatus } = await import('../../../../apps/desktop/src/lib/manualAgentDesiredStatus')
  const commit = vi.fn()
  const enable = (owner = 'A') => commitManualAgentDesiredStatus(
    { owner_user_id: owner, device_id: 'local', desired_status: 'offline' }, 'online', commit,
  )
  return { invoke, commit, enable }
}

it('enables a local agent without asking a window that hosts no account closure service', async () => {
  const { invoke, commit, enable } = await desktop(true)
  await enable()
  expect(invoke).not.toHaveBeenCalled()
  expect(commit).toHaveBeenCalledOnce()
})

it('rejects an enable click left over from another account even without a closure service', async () => {
  const { commit, enable } = await desktop(true)
  await expect(enable('B')).rejects.toMatchObject({ code: 'wrong_local_owner' })
  expect(commit).not.toHaveBeenCalled()
})

it('still requires native approval when the window hosts the account', async () => {
  const { invoke, commit, enable } = await desktop(false)
  await expect(enable()).rejects.toMatchObject({ code: 'closure_unavailable' })
  expect(invoke).toHaveBeenCalledExactlyOnceWith('account-closure:resume-paused', { ownerId: 'A' })
  expect(commit).not.toHaveBeenCalled()
})
