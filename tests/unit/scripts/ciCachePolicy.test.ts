import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

const read = (file: string) => YAML.parse(readFileSync(file, 'utf8'))
type Step = { id?: string; name?: string; uses?: string; if?: string; with?: Record<string, string>; run?: string }
function runs(step: Step, event: string, ref: string, save = 'true', local = false, electron = 'true', sourceHit = false) {
  const expression = (step.if ?? 'true').replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replaceAll('github.event_name', JSON.stringify(event)).replaceAll('github.ref', JSON.stringify(ref))
    .replaceAll('cancelled()', 'false')
    .replaceAll('inputs.save-cache', JSON.stringify(save)).replaceAll('inputs.container-image', "''")
    .replaceAll('inputs.electron', JSON.stringify(electron))
    .replaceAll('steps.source-node-key.outputs.key', JSON.stringify(local ? '' : 'source-key'))
    .replaceAll('steps.source-node-modules.outputs.cache-hit', JSON.stringify(String(sourceHit)))
    .replace(/steps\.[\w-]+\.outputs\.cache-hit/g, "'false'")
    .replace(/steps\.[\w-]+\.outputs\.local-cache/g, JSON.stringify(String(local)))
  return Function(`return (${expression})`)() as boolean
}

describe('CI cache sharing from dev (#1840)', () => {
  it.each(['setup-community', 'setup-playwright'])('%s never writes a PR/manual/main cache even when a caller asks to save', action => {
    const steps: Step[] = read(`.github/actions/${action}/action.yml`).runs.steps
    const writers = steps.filter(step => /^actions\/cache(?:\/save)?@/.test(step.uses ?? ''))
    expect(writers.length).toBeGreaterThan(0)
    for (const step of writers) {
      expect(runs(step, 'pull_request', 'refs/pull/123/merge')).toBe(false)
      expect(runs(step, 'workflow_dispatch', 'refs/heads/dev')).toBe(false)
      expect(runs(step, 'push', 'refs/heads/main')).toBe(false)
      expect(runs(step, 'push', 'refs/heads/dev')).toBe(true)
      expect(runs(step, 'push', 'refs/heads/dev', 'false')).toBe(false)
      expect(runs(step, 'push', 'refs/heads/dev', 'true', true)).toBe(false)
    }
    const restorers = steps.filter(step => step.uses === 'actions/cache/restore@v4')
    expect(restorers.length).toBeGreaterThan(0)
    expect(restorers.some(step => runs(step, 'pull_request', 'refs/pull/123/merge'))).toBe(true)
  })

  it('keeps PR ESLint and unit caches read-only and preserves the test commands', () => {
    const ci = read('.github/workflows/ci.yml')
    expect(ci['cache-mode']).toBe('read')
    for (const job of ['policy', 'unit']) {
      const steps: Step[] = ci.jobs[job].steps
      const caches = steps.filter(step => step.uses?.startsWith('actions/cache'))
      expect(caches).toHaveLength(1)
      expect(caches[0].uses).toBe('actions/cache/restore@v4')
    }
    expect(ci.jobs.unit.steps.some((step: Step) => step.run?.includes('--shard=${{ matrix.shard }}/3'))).toBe(true)
    expect(ci.jobs.policy.steps.some((step: Step) => step.run === 'pnpm lint:source')).toBe(true)
    expect(ci.jobs.policy.steps.some((step: Step) => step.run === 'pnpm typecheck')).toBe(true)
    expect(ci.on).not.toHaveProperty('push')
  })

  it('warms the exact consumer keys from dev without dispatch/PR access or cancellation starvation', () => {
    const warm = read('.github/workflows/ci-cache.yml')
    expect(warm.on).toEqual({ push: { branches: ['dev'] } })
    expect(warm['cache-mode']).toBe('write')
    expect(warm.concurrency['cancel-in-progress']).toBe(false)
    expect(warm.jobs.unit.strategy.matrix.shard).toEqual([1, 2, 3])
    const ci = read('.github/workflows/ci.yml')
    for (const [producer, consumer] of [['eslint', 'policy'], ['unit', 'unit']]) {
      const cache = (warm.jobs[producer].steps as Step[]).find(step => step.uses === 'actions/cache@v4')!
      const restore = (ci.jobs[consumer].steps as Step[]).find(step => step.uses === 'actions/cache/restore@v4')!
      expect(cache.with).toEqual(restore.with)
      expect(runs(cache, 'push', 'refs/heads/dev')).toBe(true)
      expect(runs(cache, 'pull_request', 'refs/pull/123/merge')).toBe(false)
    }
    // The seeder runs the same unit command as pull requests; another command would seed a cache no shard can use.
    const unitRun = (steps: Step[]) => steps.find(step => step.run?.startsWith('pnpm exec vitest run --project gugu'))?.run
    expect(unitRun(ci.jobs.unit.steps)).toContain('--shard=${{ matrix.shard }}/3')
    expect(unitRun(warm.jobs.unit.steps)).toBe(unitRun(ci.jobs.unit.steps))
    // PR Mac jobs run self-hosted on checkout-local caches and restore nothing from GitHub's: no macOS seed fills the quota.
    expect(Object.values(warm.jobs).map(job => (job as { 'runs-on': string })['runs-on'])).not.toContain('macos-15')
  })

  it('includes the current Vitest helpers in both the module cache key and restore prefix', () => {
    const steps: Step[] = read('.github/workflows/ci.yml').jobs.unit.steps
    const cache = steps.find(step => step.uses === 'actions/cache/restore@v4')!.with!
    const helpers = globSync('scripts/test-infra/vitest-*.ts')
    expect(helpers.length).toBeGreaterThan(0)
    for (const key of [cache.key, cache['restore-keys']]) {
      const patterns = Array.from(key.matchAll(/'(scripts\/[^']+)'/g), match => match[1])
      expect(globSync(patterns)).toEqual(expect.arrayContaining(helpers))
    }
  })

  it('prunes only older dev Vitest snapshots after all cache seeds finish', async () => {
    const { jobs } = read('.github/workflows/ci-cache.yml')
    const prune = jobs['prune-vitest']
    expect(jobs.gradle.needs).toBe('unit')
    expect(prune.needs).toBe('gradle')
    expect(prune.permissions).toEqual({ contents: 'read', actions: 'write' })
    expect(runs(prune, 'push', 'refs/heads/dev')).toBe(true)
    expect(runs(prune, 'push', 'refs/heads/main')).toBe(false)
    expect(runs(prune, 'workflow_dispatch', 'refs/heads/dev')).toBe(false)
    expect(runs(prune, 'pull_request', 'refs/pull/123/merge')).toBe(false)

    const key = (id: number, shard = 1, digest = 'a'.repeat(64)) =>
      `vitest-v1-Linux-X64-24.14.0-${digest}-shards-3-${shard}-${id.toString(16).padStart(40, '0')}`
    const row = (id: number) => ({
      id, ref: 'refs/heads/dev', key: key(id), version: 'b'.repeat(64),
      created_at: new Date(id * 1000).toISOString(),
    })
    const pages = [{ actions_caches: [row(5), row(1), row(3)] }, { actions_caches: [
      row(4), { ...row(2), last_accessed_at: '2026-12-04T00:00:00Z' },
      { ...row(6), key: key(6, 2) }, { ...row(7), key: key(7, 1, 'c'.repeat(64)) },
      { ...row(8), version: 'd'.repeat(64) }, { ...row(9), ref: 'refs/pull/123/merge' },
      { ...row(10), key: 'community-pnpm-v2-Linux-X64-24.14.0' }, row(5),
    ] }]
    const child = spawn(process.execPath, ['scripts/ci/expired-vitest-caches.mjs'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk })
    child.stdin.end(JSON.stringify(pages))
    expect(await once(child, 'close')).toEqual([0, null])
    expect(output.trim().split('\n')).toEqual(['2', '1'])
  })

  it('splits the dependency store from Electron downloads and includes runtime compatibility in the store key', () => {
    const steps: Step[] = read('.github/actions/setup-community/action.yml').runs.steps
    const stores = steps.filter(step => step.uses === 'actions/cache/restore@v4' && step.id !== 'source-node-modules')
    expect(stores).toHaveLength(2)
    expect(stores.map(step => step.with!.path)).toEqual([
      '${{ steps.cache-paths.outputs.pnpm-store }}', '${{ steps.cache-paths.outputs.electron }}',
    ])
    expect(stores[0].with!.key).toContain('${{ steps.node.outputs.node-version }}')
    expect(stores[0].with!.key).toContain("hashFiles('pnpm-lock.yaml')")
  })

  it('skips the fallback only for a verified exact Source checks archive', () => {
    const steps: Step[] = read('.github/actions/setup-community/action.yml').runs.steps
    const lookup = steps.find(step => step.id === 'source-node-key')!
    expect(lookup.if).toContain("inputs.native-pnpm == 'true' && inputs.electron == 'false'")
    expect(lookup.if).toContain("runner.os == 'Linux' && runner.environment == 'github-hosted'")
    const restore = steps.find(step => step.id === 'source-node-modules')!
    const save = steps.find(step => step.uses === 'actions/cache/save@v4' && step.with?.key === restore.with?.key)!
    expect(restore.uses).toBe('actions/cache/restore@v4')
    expect(restore.with?.['restore-keys']).toBeUndefined()
    expect(save.with).toEqual(restore.with)
    expect(restore.with?.path).toContain('apps/desktop/session-tooling/node-deps/node_modules')

    const verify = steps.find(step => step.name === 'Verify the frozen install fingerprint')!
    const record = steps.find(step => step.name === 'Record the frozen install fingerprint')!
    const install = steps.find(step => step.run?.startsWith('pnpm install ') && step.run.includes('--store-dir'))!
    expect(install.run).toContain('--frozen-lockfile')
    expect(steps.indexOf(install)).toBeLessThan(steps.indexOf(record))
    expect(steps.indexOf(record)).toBeLessThan(steps.indexOf(save))
    expect(verify.run).toContain('cmp -s - node_modules/.gugu-source-dependencies-key')
    expect(verify.run).toContain('exit 1')
    expect(record.run).toContain('node_modules/.gugu-source-dependencies-key')
    expect(runs(verify, 'pull_request', 'refs/pull/123/merge', 'true', false, 'false', true)).toBe(true)
    expect(runs(record, 'pull_request', 'refs/pull/123/merge')).toBe(false)
    for (const step of [steps.find(step => step.id === 'pnpm-cache')!, install, save]) {
      expect(runs(step, 'push', 'refs/heads/dev', 'true', false, 'false', true)).toBe(false)
      expect(runs(step, 'push', 'refs/heads/dev', 'true', false, 'false')).toBe(true)
    }
  })

  it('uses a native-only pnpm archive without Electron for Source checks and its seeder', () => {
    const steps: Step[] = read('.github/actions/setup-community/action.yml').runs.steps
    const electron = steps.filter(step => step.with?.path === '${{ steps.cache-paths.outputs.electron }}')
    expect(electron).toHaveLength(2)
    for (const step of electron) {
      expect(runs(step, 'push', 'refs/heads/dev', 'true', false, 'false')).toBe(false)
      expect(runs(step, 'push', 'refs/heads/dev', 'true', false, 'true')).toBe(true)
    }
    // The install skips only the eager download; electron's index.js would fetch the binary on require.
    const installs = steps.filter(step => step.run?.startsWith('pnpm install '))
    expect(installs).toHaveLength(2)
    for (const step of installs) {
      expect((step as Step & { env?: Record<string, string> }).env?.GUGU_SKIP_ELECTRON_BINARY)
        .toBe("${{ inputs.electron == 'false' && '1' || '' }}")
    }
    const ci = read('.github/workflows/ci.yml')
    const warm = read('.github/workflows/ci-cache.yml')
    const setupOf = (job: { steps: Step[] }) => job.steps.find(step => step.uses === './.github/actions/setup-community')!
    for (const job of [ci.jobs.policy, warm.jobs.eslint]) {
      expect(setupOf(job).with).toMatchObject({ electron: 'false', 'native-pnpm': 'true' })
    }
    expect(setupOf(warm.jobs.unit).with?.['save-cache']).toBe("${{ matrix.shard == 1 && 'true' || 'false' }}")
    const full = ['unit', 'renderer-build', 'desktop-build-linux', 'android-build', 'session-browser', 'web-smoke', 'supabase-contract']
    for (const job of [...full.map(id => ci.jobs[id]), warm.jobs.unit]) {
      expect(setupOf(job).with?.electron).toBeUndefined()
      expect(setupOf(job).with?.['native-pnpm']).toBeUndefined()
    }
  })

  it('seeds and verifies desktop tools on the shard that installs Electron', () => {
    const { eslint, unit } = read('.github/workflows/ci-cache.yml').jobs
    const desktop = (step: Step) => step.uses === './.github/actions/setup-linux-tools' && step.with?.profile === 'desktop'
    expect(eslint.steps.some(desktop)).toBe(false)
    const tools = unit.steps.findIndex(desktop)
    const setup = unit.steps.findIndex((step: Step) => step.uses === './.github/actions/setup-community')
    expect(setup).toBeGreaterThanOrEqual(0)
    expect(tools).toBeGreaterThan(setup)
    expect(unit.steps[tools].if).toBe('matrix.shard == 1')
    expect(unit.steps[setup].with?.electron).toBeUndefined()
  })
})
