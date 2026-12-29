// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { OWN_SERVER_ENV } from '@gugu/core/cloud/ownServer'
import { applicationIconId, currentApplicationIcon } from '../../../apps/desktop/shared/application-icon'
import { startPhoneApplicationIcon } from '../../../apps/desktop/src/platform/capacitorApplicationIcon'

const native = vi.hoisted(() => ({ apply: vi.fn().mockResolvedValue(undefined), isNative: vi.fn(() => true), error: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: native.isNative },
  registerPlugin: (name: string) => name === 'GuguApplicationIcon' ? native : null,
}))
vi.mock('../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => native }))
vi.mock('../../../apps/desktop/shared/application-icons.json', () => ({
  default: { icons: [{ id: 'alpha' }, { id: 'beta' }], servers: {
    'https://one.example.invalid': 'alpha',
    'https://two.example.invalid:8443': 'beta',
  } },
}))

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })
function server(url: string) {
  vi.stubEnv(OWN_SERVER_ENV, JSON.stringify({ url, anonKey: 'example' }))
}

it('applies only the saved backend on every new page or relaunch, including returning to the official server', () => {
  for (const url of ['https://one.example.invalid', 'https://two.example.invalid:8443', 'https://two.example.invalid', '']) {
    if (url) server(url)
    else vi.stubEnv(OWN_SERVER_ENV, undefined)
    startPhoneApplicationIcon()
  }
  expect(native.apply.mock.calls).toEqual(['alpha', 'beta', 'default', 'default'].map(id => [{ id }]))
})

it.each(['https://one.example.invalid.evil.invalid', 'https://one.example.invalid/path', 'http://one.example.invalid',
  'https://one.example.invalid:9443', 'https://one.example.invalid@two.example.invalid'])('rejects a near match %s', url => {
  server(url)
  expect(currentApplicationIcon()).toBe('default')
})

it('restores the default when a new release retires a channel', () => {
  expect(applicationIconId('https://one.example.invalid', { icons: [], servers: {} })).toBe('default')
})

it('leaves a browser alone', () => {
  native.isNative.mockReturnValueOnce(false)
  startPhoneApplicationIcon()
  expect(native.apply).not.toHaveBeenCalled()
})

it('reports a failed native switch without changing the selected backend', async () => {
  server('https://one.example.invalid')
  native.apply.mockRejectedValueOnce(new Error('native failure'))
  startPhoneApplicationIcon()
  await vi.waitFor(() => expect(native.error).toHaveBeenCalledOnce())
  expect(currentApplicationIcon()).toBe('alpha')
})
