import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ showModal: vi.fn(), shouldConfirm: vi.fn() }))
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal: mocks.showModal }))
vi.mock('@renderer/features/settings/interface-confirm-preference', () => ({
  canOfferDontAskAgain: () => true, shouldConfirm: mocks.shouldConfirm, stopAsking: vi.fn(),
}))
vi.mock('@/lib/userFacingError', () => ({ messageForUser: String }))
vi.mock('@renderer/features/sessions/leave-session-view', () => ({ leaveSessionView: vi.fn() }))
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }))
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }))
vi.mock('@renderer/utils/logger', () => ({ log: { error: vi.fn() } }))
vi.mock('@renderer/features/sessions/archived-toast-hint', () => ({ ArchivedToastHint: () => null }))
vi.mock('@renderer/features/sessions/children-not-reached', () => ({ tellChildrenNotReached: vi.fn() }))
vi.mock('@renderer/features/sessions/session-descendants', () => ({ countSessionDescendants: vi.fn() }))
vi.mock('@renderer/features/sessions/restore-session-flow', () => ({ restoreArchivedSession: vi.fn() }))
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({ sessionRegistry: {} }))

const { confirmArchive } = await import('@renderer/features/sessions/archive-session-flow')

beforeEach(() => {
  vi.resetAllMocks()
  mocks.shouldConfirm.mockReturnValue(true)
})

describe('retired assistant archive confirmation', () => {
  it('offers no removal and ignores a stale checkbox value when keeping identity', () => {
    const proceed = vi.fn()
    confirmArchive({ childCount: 0, identity: 'keep', proceed })
    const modal = mocks.showModal.mock.calls.at(-1)![1]
    expect(modal.option).toBeUndefined()
    modal.onSuccess({ dontAskAgain: false, scopeChecked: false, optionChecked: true })
    expect(proceed).toHaveBeenCalledWith(false, false)
  })

  it('keeps identity when confirmation has been disabled', () => {
    mocks.shouldConfirm.mockReturnValue(false)
    const proceed = vi.fn()
    confirmArchive({ childCount: 0, identity: 'keep', proceed })
    expect(mocks.showModal).not.toHaveBeenCalled()
    expect(proceed).toHaveBeenCalledWith(false, false)
  })

  it('preserves the current ordinary confirmation option', () => {
    confirmArchive({ childCount: 0, proceed: vi.fn() })
    expect(mocks.showModal.mock.calls.at(-1)![1].option).toMatchObject({ defaultChecked: true })
  })

  it('still asks for explicit orphan removal when ordinary confirmation is disabled', () => {
    mocks.shouldConfirm.mockReturnValue(false)
    const proceed = vi.fn()
    confirmArchive({ childCount: 0, identity: 'only', proceed })
    const modal = mocks.showModal.mock.calls.at(-1)![1]
    // Removal is all there is to confirm, and the description says so: no checkbox about keeping or restoring.
    expect(modal.option).toBeUndefined()
    modal.onSuccess({ dontAskAgain: false, scopeChecked: false, optionChecked: false })
    expect(proceed).toHaveBeenCalledWith(false, true)
  })
})
