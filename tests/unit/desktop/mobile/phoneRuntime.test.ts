// @vitest-environment node
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { awaitPending } from '../../../support/awaitFact'
import { mobileRuntimeResolver } from '../../../../scripts/build/mobile-runtime-resolver.mjs'

/** The headless modules use TS contracts plus a Capacitor transport alias, exactly as the APK
 * bundle does. Run their Node unit tests after that same compilation, without a live service. */
it('preserves phone runtime identity, delivery, permissions, confirmation and recovery contracts', async () => {
  const root = process.cwd()
  const { source, alias } = await mobileRuntimeResolver(root)
  // The APK keeps Photon outside the bundle with its WASM. Resolve the real package for the temp test bundle too.
  const photonEntry = pathToFileURL(createRequire(join(source, 'agent.mjs')).resolve('@silvia-odwyer/photon-node')).href
  const tests = (await readdir(source)).filter((name) => name.endsWith('.test.mjs'))
  expect(tests).toContain('phone-actions.test.mjs')
  expect(tests).toContain('phone-agent-host.test.mjs')
  const out = await mkdtemp(join(tmpdir(), 'gugu-phone-runtime-unit-'))
  try {
    await build({ entryPoints: tests.map((name) => join(source, name)), outdir: out, bundle: true, platform: 'node', target: 'node24', format: 'esm', outExtension: { '.js': '.mjs' },
      alias,
      plugins: [{ name: 'phone-runtime-photon', setup(resolver) {
        resolver.onResolve({ filter: /^@silvia-odwyer\/photon-node$/ }, () => ({ path: photonEntry, external: true }))
      } }],
      banner: { js: "import { createRequire as __guguCreateRequire } from 'node:module'; const require = __guguCreateRequire(import.meta.url);" }, logLevel: 'silent' })
    // esbuild does not emit data files read relative to a bundled import.meta.url.
    await cp(join(source, 'fixtures'), join(out, 'fixtures'), { recursive: true })
    // One process for all files, run one after another, and exit when the last test ends: of ~17 s, the tests took 3 s
    // and the rest went to a process per file and to waiting for timers the tests left behind.
    // No wall-clock cap (vitest.config.ts @@@no-case-budget): under load the same run takes many times longer and is
    // still right; a hang is bounded by the CI job, and the heartbeat says this step is the one still running.
    const { stdout } = await awaitPending('phone runtime contract tests', promisify(execFile)(process.execPath, ['--test', '--test-isolation=none', '--test-force-exit', ...tests.map((name) => join(out, name))], { cwd: root, maxBuffer: 2 * 1024 * 1024 })).catch((cause: unknown) => {
      const failure = cause as { stdout?: string; stderr?: string }
      throw new Error(`Phone runtime contract tests failed:\n${failure.stdout ?? ''}\n${failure.stderr ?? ''}`, { cause })
    })
    expect(stdout).toMatch(/(?:# fail 0|ℹ fail 0)/)
    expect(stdout).toMatch(/(?:# tests [1-9]\d*|ℹ tests [1-9]\d*)/)
  } finally { await rm(out, { recursive: true, force: true }) }
})
