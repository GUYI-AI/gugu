import { afterEach, expect, it, vi } from 'vitest'
import { readIOSAppVersion } from '../../../../apps/desktop/src/platform/iosAppVersion'

afterEach(() => vi.unstubAllGlobals())

it('shows the exact desktop release, including its Beta identity', () => {
  for (const version of ['0.3.15', '0.3.16-beta.46789177574.1']) {
    vi.stubGlobal('__APP_VERSION__', version)
    expect(readIOSAppVersion()).toBe(version)
  }
})

it('reports a missing build identity instead of displaying the TestFlight marketing version', () => {
  for (const value of [undefined, '']) {
    vi.stubGlobal('__APP_VERSION__', value)
    expect(() => readIOSAppVersion()).toThrow('This iOS build carries no app version')
  }
})
