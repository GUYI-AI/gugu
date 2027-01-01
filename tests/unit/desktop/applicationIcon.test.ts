// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { applicationIconId } from '../../../apps/desktop/shared/application-icon'
import { applyAccountIcon, startPhoneApplicationIcon } from '../../../apps/desktop/src/platform/capacitorApplicationIcon'

const native = vi.hoisted(() => ({ apply: vi.fn().mockResolvedValue(undefined), isNative: vi.fn(() => true), error: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: native.isNative },
  registerPlugin: (name: string) => name === 'GuguApplicationIcon' ? native : null,
}))
vi.mock('../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => native }))
vi.mock('../../../apps/desktop/shared/application-icons.json', () => ({
  default: { icons: [{ id: 'alpha' }, { id: 'beta' }] },
}))

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it('follows the active team on one installation and returns to stock when leaving', () => {
  startPhoneApplicationIcon()
  expect(native.apply).not.toHaveBeenCalled()
  for (const id of ['alpha', 'beta', 'retired', undefined]) applyAccountIcon(id)
  expect(native.apply.mock.calls).toEqual(['alpha', 'beta', 'default', 'default'].map(id => [{ id }]))
})

it.each(['https://example.invalid', '../alpha', 'Alpha', '', 'none', null, { id: 'alpha' }])('rejects unlisted input %j', value => {
  expect(applicationIconId(value)).toBe('default')
})

it('returns to default when the last packaged icon is retired', () => {
  expect(applicationIconId('alpha', { icons: [] })).toBe('default')
})

it('forwards packaged identifiers only to the desktop host and leaves a plain browser alone', () => {
  native.isNative.mockReturnValue(false)
  try {
    applyAccountIcon('alpha')
    const desktop = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('guguApplicationIcon', desktop)
    applyAccountIcon('alpha')
    applyAccountIcon('https://example.invalid')
    expect(desktop.mock.calls).toEqual([['alpha'], ['default']])
    expect(native.apply).not.toHaveBeenCalled()
  } finally { native.isNative.mockReturnValue(true) }
})

it('reports a failed native switch', async () => {
  native.apply.mockRejectedValueOnce(new Error('unavailable'))
  applyAccountIcon('alpha')
  await vi.waitFor(() => expect(native.error).toHaveBeenCalledOnce())
})
