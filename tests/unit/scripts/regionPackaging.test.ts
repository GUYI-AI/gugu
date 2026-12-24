/**
 * The China edition (`GUGU_REGION=cn`): its own names everywhere it sits beside the other edition, taken from
 * apps/desktop/electron/regions.json; packaging refuses while any of them is empty.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { guguLinkScheme, tierSuffix } from '../../../packages/core/src/shared/ui/linkScheme.mjs'
import { serverLauncher, windowsLauncher } from '../../../scripts/gugu-server/launcher.mjs'

const repoRoot = path.resolve(__dirname, '../../..')
const require_ = createRequire(import.meta.url)
const builderFile = path.join(repoRoot, 'electron-builder.cjs')
const regionsFile = path.join(repoRoot, 'apps/desktop/electron/regions.json')

// Made-up names: the real ones are not decided.
const NAMES = {
  productName: 'Example CN',
  appId: 'cn.example.app',
  macAppId: 'cn.example.mac',
  artifactPrefix: 'example-cn',
  dbHost: 'db.example.cn',
  siteOrigin: 'https://example.cn',
  feeds: {
    stable: 'https://download.example.cn/releases',
    market: 'https://download.example.cn/market/',
    serverDownload: 'https://download.example.cn/releases/server',
  },
}

type BuilderConfig = {
  appId: string
  productName: string
  artifactName: string
  extraMetadata: { name: string; desktopName: string }
  protocols: { schemes: string[] }[]
  publish: { url: string }
  mac: { appId?: string }
  nsis: { include?: string }
}

/** electron-builder.cjs is fixed at require time; `cn` stands in for regions.json's content. */
function builderConfig(env: Record<string, string>, cn?: typeof NAMES): BuilderConfig {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  delete require_.cache[builderFile]
  delete require_.cache[regionsFile]
  if (cn) require_(regionsFile).cn = cn
  try {
    return require_(builderFile) as BuilderConfig
  } finally {
    delete require_.cache[builderFile]
    delete require_.cache[regionsFile]
  }
}

afterEach(() => vi.unstubAllEnvs())

describe('China edition packaging', () => {
  test('refuses to package while names are empty, and says which', () => {
    const empty = { ...NAMES, appId: '', feeds: { ...NAMES.feeds, market: '' } }
    expect(() => builderConfig({ GUGU_TIER: 'production', GUGU_REGION: 'cn' }, empty))
      .toThrow(/regions\.json \(empty: appId, feeds\.market\)/)
  })

  test('takes every name from regions.json', () => {
    const config = builderConfig({ GUGU_TIER: 'production', GUGU_REGION: 'cn' }, NAMES)
    expect(config.appId).toBe('cn.example.app')
    expect(config.mac.appId).toBe('cn.example.mac')
    expect(config.productName).toBe('Example CN')
    expect(config.artifactName.startsWith('example-cn-')).toBe(true)
    expect(config.extraMetadata).toMatchObject({ name: 'example-cn', desktopName: 'example-cn.desktop' })
    expect(config.protocols[0].schemes).toEqual(['gugu-cn'])
    expect(config.publish.url).toBe(NAMES.feeds.stable)
  })

  test('acceptance builds keep their own names and do not install into the Beta folder', () => {
    const config = builderConfig({ GUGU_TIER: 'acceptance-local', GUGU_REGION: 'cn' }, NAMES)
    expect(config.appId).toBe('cn.example.app.acceptance-local')
    expect(config.extraMetadata.name).toBe('example-cn-acceptance-local')
    expect(config.protocols[0].schemes).toEqual(['gugu-cn-acceptance-local'])
    expect(config.nsis.include).toMatch(/production-installer\.nsh$/)
  })

  test('has no Beta, and no other region is accepted', () => {
    expect(() => builderConfig({ GUGU_TIER: 'beta', GUGU_REGION: 'cn' }, NAMES)).toThrow(/production only/)
    expect(() => builderConfig({ GUGU_TIER: 'production', GUGU_REGION: 'us' })).toThrow(/Unknown GUGU_REGION/)
  })

  test('leaves the other edition as it was', () => {
    const config = builderConfig({ GUGU_TIER: 'production', GUGU_REGION: '' })
    expect(config).toMatchObject({ appId: 'com.gugu.app', productName: '咕咕' })
    expect(config.protocols[0].schemes).toEqual(['gugu'])
  })
})

describe('China edition suffix', () => {
  const cases = [
    ['production', '', ''], ['stable', '', ''], ['beta', '', '-beta'],
    ['production', 'cn', '-cn'], ['stable', 'cn', '-cn'], ['beta', 'cn', '-cn-beta'],
  ] as const

  test.each(cases)('%s in region "%s" adds "%s"', (name, region, suffix) => {
    expect(tierSuffix(name, region)).toBe(suffix)
    expect(guguLinkScheme({ tier: name, devLaunch: false, region })).toBe(`gugu${suffix}`)
  })

  // launcher.mjs writes the rule out instead of importing it (the arm64 packaging container has no packages/).
  test.each(cases.filter(([name]) => name !== 'production'))('server launchers: %s in region "%s" adds "%s"', (channel, region, suffix) => {
    expect(serverLauncher('1.0.0', channel, region)).toContain(`$HOME/.gugu-server${suffix}"`)
    expect(windowsLauncher('1.0.0', channel, region)).toContain(`\\.gugu-server${suffix}"`)
  })

  // install.sh states the same rule in shell.
  test.skipIf(process.platform === 'win32').each(cases.filter(([name]) => name !== 'production'))(
    'install.sh: %s in region "%s" adds "%s"', (channel, region, suffix) => {
      const script = fs.readFileSync(path.join(repoRoot, 'scripts/gugu-server/install.sh'), 'utf8')
      const start = script.indexOf('case "${GUGU_SERVER_REGION:-}" in')
      const block = script.slice(start, script.indexOf('SERVER_HOME=', start))
      const out = execFileSync('sh', ['-c', `die() { exit 1; }\nCHANNEL=${channel}\n${block}printf %s "$SUFFIX"`],
        { env: { PATH: process.env.PATH, GUGU_SERVER_REGION: region }, encoding: 'utf8' })
      expect(out).toBe(suffix)
    })
})
