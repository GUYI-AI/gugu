// The sentence under "“咕咕” would like to access…" follows the person's system language: English unless the bundle
// carries a table for it. Neither macOS nor iOS gives a Traditional Chinese system the Simplified table by itself.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../../..')
const read = (file: string) => readFileSync(path.join(root, file), 'utf8')
const HAN = /\p{Script=Han}/u

const table = (file: string) => Object.fromEntries(
  [...read(file).matchAll(/^"(\w+)" = "((?:[^"\\]|\\.)*)";$/gm)].map(([, key, text]) => [key!, text!]))
const usage = (entries: Record<string, unknown>) => Object.entries(entries).filter(([key]) => key.endsWith('UsageDescription'))

function expectLanguages(base: Record<string, unknown>, chinese: Record<string, string>) {
  expect(usage(base).length).toBeGreaterThan(0)
  for (const [key, text] of usage(base)) {
    expect(text, key).not.toMatch(HAN)
    expect(chinese[key], key).toMatch(HAN)
  }
}

describe('system permission prompts', () => {
  it('Mac app: English, with Chinese for both Chinese systems', () => {
    const { mac } = createRequire(import.meta.url)(path.join(root, 'electron-builder.cjs')) as {
      mac: { extendInfo: Record<string, string>; extraResources: { from: string; to: string }[] } }
    const from = 'build-resources/mac-permission-prompts'
    expect(mac.extraResources.filter(entry => entry.from === from).map(entry => entry.to)).toEqual(['zh_CN.lproj', 'zh_TW.lproj'])
    expectLanguages(mac.extendInfo, table(`${from}/InfoPlist.strings`))
  })

  it('iPhone app: English, with Chinese for both Chinese systems', () => {
    const app = 'apps/mobile/ios/App/App'
    const base = Object.fromEntries([...read(`${app}/Info.plist`).matchAll(/<key>(\w+)<\/key>\s*<string>([^<]*)<\/string>/g)].map(([, key, text]) => [key!, text!]))
    for (const language of ['zh-Hans', 'zh-Hant']) {
      expectLanguages(base, table(`${app}/${language}.lproj/InfoPlist.strings`))
      expect(read('apps/mobile/ios/App/App.xcodeproj/project.pbxproj')).toContain(`path = "${language}.lproj/InfoPlist.strings"`)
    }
    for (const [key, text] of usage(base)) expect(table(`${app}/en.lproj/InfoPlist.strings`)[key], key).toBe(text)
  })
})
