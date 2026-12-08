import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type Rollup } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'
import { ownBuiltinImportsIn, rendererNodeBuiltinGuard } from '../../../scripts/build/renderer-node-builtin-guard.mts'

// #1931 The desktop window stayed on the splash screen: the release contract's `node:crypto` has no implementation in
// the renderer. The guard refuses such a build; here it runs on a real minified vite build, as the renderer build does.
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'renderer-node-builtin-'))
mkdirSync(join(work, 'node_modules'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

async function rendererBuild(name: string, source: string): Promise<string[]> {
  const entry = join(work, `${name}.ts`)
  writeFileSync(entry, source)
  const output = await build({
    configFile: false, logLevel: 'silent', root: work, cacheDir: join(work, 'node_modules', '.vite'),
    // The page's release check sits in the session renderer and reaches the shared contract by these two aliases.
    resolve: { alias: {
      '@gugu/core': join(repo, 'packages/core/src'),
      '@shared': join(repo, 'apps/desktop/src/session/shared'),
      '@renderer': join(repo, 'apps/desktop/src/session/renderer'),
    } },
    build: { outDir: join(work, 'out', name), write: false, minify: true, rolldownOptions: { input: entry, preserveEntrySignatures: 'strict' } },
    plugins: [rendererNodeBuiltinGuard(repo)],
  }) as Rollup.RollupOutput
  return output.output.flatMap((chunk) => (chunk.type === 'chunk' ? chunk.moduleIds : []))
}

describe('the renderer build refuses Node built-ins', () => {
  it('names the built-ins our own source imports and who imported them; leaves dependencies alone', () => {
    const importers = (id: string) => ({
      '__vite-browser-external:node:crypto': ['/r/src/contract.mjs', '/r/node_modules/libsodium/dist/libsodium.mjs'],
      '__vite-browser-external:fs/promises': ['/r/node_modules/some-dep/index.js'],
    } as Record<string, string[]>)[id] ?? []
    expect(ownBuiltinImportsIn([
      '/r/apps/desktop/src/main.tsx',
      '__vite-browser-external:node:crypto',
      '__vite-browser-external:fs/promises',
    ], importers)).toEqual([{ module: 'crypto', importers: ['/r/src/contract.mjs'] }])
  })

  it('fails a real renderer build that imports node:crypto', async () => {
    await expect(rendererBuild('node-crypto', "import { createHash } from 'node:crypto'\nexport const h = (s: string) => createHash('sha256').update(s).digest('hex')\n"))
      .rejects.toThrow(/\[renderer-node-builtin\].*crypto \(imported by .*node-crypto\.ts\)/)
  })

  it('builds the page\'s release check: the contract\'s web copy, not the mirror and no built-in', async () => {
    const web = join(repo, 'apps/desktop/src/session/renderer/lib/apps/release/release-trust-web.ts')
    const modules = await rendererBuild('release', `export { verifyMarketRelease } from '${web}'\n`)
    expect(modules.some((id) => id.endsWith('/release-contract-web.mjs'))).toBe(true)
    expect(modules.some((id) => id.endsWith('/release-crypto-web.ts'))).toBe(true)
    expect(modules.filter((id) => id.endsWith('/release-contract.mjs') || id.startsWith('__vite-browser-external'))).toEqual([])
  })
})
