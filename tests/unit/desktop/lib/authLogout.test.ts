import { beforeEach, describe, expect, it, vi } from 'vitest'

const test = vi.hoisted(() => ({ order: [] as string[], logout: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/sessionCoordinator', () => ({ sessionCoordinator: { logout: test.logout } }))

import { finishSignedOut, logout } from '../../../../apps/desktop/src/lib/authLogout'

beforeEach(() => {
  vi.clearAllMocks(); test.order = []
  test.logout.mockImplementation(async () => { test.order.push('logout'); return { success: true } })
})
describe('sign-out tail', () => {
  it('logout signs out live, then reports, in place', async () => {
    const onSignedOut = vi.fn(() => { test.order.push('signed-out') })
    expect(await logout(onSignedOut)).toEqual({ success: true })
    expect(test.order).toEqual(['logout', 'signed-out'])
  })
  it('a failed sign-out runs no part of the tail', async () => {
    test.logout.mockResolvedValueOnce({ success: false })
    const onSignedOut = vi.fn()
    expect(await logout(onSignedOut)).toEqual({ success: false })
    expect(onSignedOut).not.toHaveBeenCalled()
  })
  it('the shared tail never signs out again', () => {
    const onSignedOut = vi.fn()
    finishSignedOut(onSignedOut)
    expect(onSignedOut).toHaveBeenCalledOnce()
    expect(test.logout).not.toHaveBeenCalled()
  })
})
