import { expect, it } from 'vitest'
import { mobileAppIdentity } from '../../../../capacitor.config'

it('keeps Beta and production installation identities separate', () => {
  expect(mobileAppIdentity('production')).toEqual({ appId: 'app.gugu.chat', appName: '咕咕' })
  expect(mobileAppIdentity('beta')).toEqual({ appId: 'app.gugu.chat.beta', appName: '咕咕 Beta' })
})

it('refuses an unknown tier instead of silently using the production identity', () => {
  expect(() => mobileAppIdentity('other')).toThrow('Unknown mobile app tier')
})
