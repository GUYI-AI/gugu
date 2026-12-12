import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { cachedNativeRebuild, nativeRebuildCacheKey } = require('../../../scripts/build/rebuild-native.cjs')

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'native-cache-')); roots.push(root)
  for (const name of ['better-sqlite3', 'node-pty']) {
    mkdirSync(join(root, 'node_modules', name, 'lib'), { recursive: true })
    writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, main: 'lib/index.js' }))
    writeFileSync(join(root, 'node_modules', name, 'lib', 'index.js'), '')
  }
  mkdirSync(join(root, 'node_modules', 'electron'), { recursive: true })
  writeFileSync(join(root, 'node_modules', 'electron', 'package.json'), JSON.stringify({ name: 'electron', version: '45.3.4' }))
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  const cache = join(root, 'cache')
  let builds = 0
  const rebuild = () => {
    builds++
    for (const name of ['better-sqlite3', 'node-pty']) {
      const release = join(root, 'node_modules', name, 'build', 'Release')
      mkdirSync(release, { recursive: true })
      writeFileSync(join(release, `${name}.node`), `build ${builds}`)
    }
  }
  const node = (name: string) => readFileSync(join(root, 'node_modules', name, 'build', 'Release', `${name}.node`), 'utf8')
  const run = (arch = 'x64', env: Record<string, string> = { GUGU_NATIVE_REBUILD_CACHE: cache }) =>
    cachedNativeRebuild({ root, platform: 'win32', arch, env, rebuild })
  return { root, cache, run, node, builds: () => builds }
}

describe('@@@native-rebuild-cache', () => {
  it('rebuilds on every call when no cache directory is configured', () => {
    const f = fixture()
    f.run('x64', {}); f.run('x64', {})
    expect(f.builds()).toBe(2)
  })

  it('rebuilds once, then restores the exact build/Release trees from the cache', () => {
    const f = fixture()
    f.run()
    expect(f.builds()).toBe(1)
    rmSync(join(f.root, 'node_modules', 'node-pty', 'build'), { recursive: true })
    writeFileSync(join(f.root, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better-sqlite3.node'), 'stale')
    f.run()
    expect(f.builds()).toBe(1)
    expect(f.node('better-sqlite3')).toBe('build 1')
    expect(f.node('node-pty')).toBe('build 1')
  })

  it('misses when an input of the compile changes, and keeps one entry per platform-arch', () => {
    const f = fixture()
    f.run('x64')
    f.run('arm64')
    expect(f.builds()).toBe(2)
    writeFileSync(join(f.root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n# node-pty bumped\n')
    f.run('x64')
    expect(f.builds()).toBe(3)
    const x64 = nativeRebuildCacheKey({ root: f.root, platform: 'win32', arch: 'x64', env: {} })
    const entries = readdirSync(f.cache)
    expect(entries).toHaveLength(2)
    expect(entries).toContain(x64)
    expect(entries.some(entry => entry.startsWith('win32-arm64-'))).toBe(true)
    const key = (env: Record<string, string>) => nativeRebuildCacheKey({ root: f.root, platform: 'win32', arch: 'x64', env })
    expect(key({ CXXFLAGS: '-O0' })).not.toBe(key({}))
    writeFileSync(join(f.root, 'node_modules', 'electron', 'package.json'), JSON.stringify({ name: 'electron', version: '45.3.5' }))
    expect(key({})).not.toBe(x64)
  })

  it('never stores a failed rebuild', () => {
    const f = fixture()
    expect(() => cachedNativeRebuild({ root: f.root, platform: 'win32', arch: 'x64', env: { GUGU_NATIVE_REBUILD_CACHE: f.cache },
      rebuild: () => { throw new Error('node-gyp failed') } })).toThrow(/node-gyp failed/)
    f.run()
    expect(f.builds()).toBe(1)
  })
})
