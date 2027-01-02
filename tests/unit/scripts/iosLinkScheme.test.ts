import { readFileSync } from 'node:fs'
import { guguLinkScheme } from '@gugu/core/shared/ui/guguLink'
import { expect, it } from 'vitest'

const app = 'apps/mobile/ios/App'

it('the iPhone app registers the link scheme of its tier, production, Beta and global apart', () => {
  expect(readFileSync(`${app}/App/Info.plist`, 'utf8'))
    .toMatch(/<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>\$\(GUGU_IOS_LINK_SCHEME\)<\/string>/)
  const project = readFileSync(`${app}/App.xcodeproj/project.pbxproj`, 'utf8')
  const settings = [...project.matchAll(/GUGU_IOS_LINK_SCHEME(_\w*)? = "?([^";]+)"?;/g)].map(([, tier, value]) => [tier ?? '', value])
  const once = [
    ['_', guguLinkScheme({ tier: undefined, devLaunch: false })],
    ['_production', guguLinkScheme({ tier: 'production', devLaunch: false })],
    ['_beta', guguLinkScheme({ tier: 'beta', devLaunch: false })],
    ['_global', guguLinkScheme({ tier: 'global', devLaunch: false })],
    ['', '$(GUGU_IOS_LINK_SCHEME_$(GUGU_TIER))'],
  ]
  expect(settings).toEqual([...once, ...once]) // Debug and Release
})
