import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { mobileAppIdentity } from '../../../capacitor.config'

it('gives the global iOS build the identity the other platforms use, in every configuration', () => {
  const project = readFileSync('apps/mobile/ios/App/App.xcodeproj/project.pbxproj', 'utf8')
  const declared = (name: string) => [...project.matchAll(new RegExp(`${name}_global = "?([^";]+)"?;`, 'g'))].map(match => match[1])
  const { appId, appName } = mobileAppIdentity('global')
  expect(declared('GUGU_IOS_BUNDLE_ID')).toEqual([appId, appId])
  expect(declared('GUGU_IOS_DISPLAY_NAME')).toEqual([appName, appName])
})
