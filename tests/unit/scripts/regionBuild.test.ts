import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assertRegionInput, assertRegionOutput, clearOutputForRegion, CN_MARK, regionAliases, regionGuard,
} from '../../../scripts/region/region.mjs'

const file = (region: string) => `/repo/packages/core/src/${region}/index.ts`

describe('region build switch', () => {
  it('points the one alias at the directory GUGU_REGION names', () => {
    expect(regionAliases({})['@gugu/core/region']).toMatch(/packages\/core\/src\/region-global$/)
    expect(regionAliases({ GUGU_REGION: 'cn' })['@gugu/core/region']).toMatch(/packages\/core\/src\/region-cn$/)
    expect(() => regionAliases({ GUGU_REGION: 'us' })).toThrow('Unknown GUGU_REGION')
  })

  it.each([[{}, 'region-cn', 'region-global'], [{ GUGU_REGION: 'cn' }, 'region-global', 'region-cn']])(
    'fails a build of %o that reaches the other region’s files', (env, other, own) => {
      expect(() => regionGuard(env).load(file(other))).toThrow(other)
      expect(() => assertRegionInput(`packages\\core\\src\\${other}\\index.ts`, env)).toThrow(other)
      expect(regionGuard(env).load(file(own))).toBeNull()
    })
})

describe('what a finished build may contain', () => {
  it('has the mark in every China source file', () => {
    const dir = regionAliases({ GUGU_REGION: 'cn' })['@gugu/core/region']
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) expect(readFileSync(join(entry.parentPath, entry.name), 'utf8'), entry.name).toContain(CN_MARK)
    }
  })

  it('rejects China content in the default build, also when left over, and its absence in the China build', () => {
    const out = mkdtempSync(join(tmpdir(), 'gugu-region-'))
    try {
      mkdirSync(join(out, 'chunks'))
      writeFileSync(join(out, 'main.js'), 'run()')
      expect(() => assertRegionOutput([out], {})).not.toThrow()
      expect(() => assertRegionOutput([out], { GUGU_REGION: 'cn' })).toThrow('nothing in')
      writeFileSync(join(out, 'chunks/main-old.js'), `throw Error('[${CN_MARK}] x')`)
      expect(() => assertRegionOutput([out], {})).toThrow('main-old.js')
      expect(() => assertRegionOutput([out], { GUGU_REGION: 'cn' })).not.toThrow()
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  it.each([
    ['the default build over its own output', {}, 'run()', true],
    ['the default build over China output', {}, `throw Error('[${CN_MARK}] x')`, false],
    ['a China build', { GUGU_REGION: 'cn' }, 'run()', false],
  ])('before %s, keeps the old files only when they may stay', (_case, env, old, kept) => {
    const out = mkdtempSync(join(tmpdir(), 'gugu-region-'))
    try {
      writeFileSync(join(out, 'main-old.js'), old)
      clearOutputForRegion(out, env)
      expect(existsSync(join(out, 'main-old.js'))).toBe(kept)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})
