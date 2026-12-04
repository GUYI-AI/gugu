import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

const read = (file: string) => YAML.parse(readFileSync(file, 'utf8'))
type Step = { uses?: string; if?: string; with?: Record<string, string>; run?: string }
function runs(step: Step, event: string, ref: string, save = 'true', local = false, electron = 'true') {
  const expression = (step.if ?? 'true').replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replaceAll('github.event_name', JSON.stringify(event)).replaceAll('github.ref', JSON.stringify(ref))
    .replaceAll('inputs.save-cache', JSON.stringify(save)).replaceAll('inputs.container-image', "''")
    .replaceAll('inputs.electron', JSON.stringify(electron))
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
    expect(read('.github/workflows/ci-dev-linux.yml')['cache-mode']).toBe('read')
    for (const job of ['policy', 'unit']) {
      const steps: Step[] = ci.jobs[job].steps
      const caches = steps.filter(step => step.uses?.startsWith('actions/cache'))
      expect(caches).toHaveLength(1)
      expect(caches[0].uses).toBe('actions/cache/restore@v4')
    }
    expect(ci.jobs.unit.steps.some((step: Step) => step.run?.includes('--shard=${{ matrix.shard }}/3'))).toBe(true)
    expect(ci.jobs.policy.steps.some((step: Step) => step.run === 'pnpm lint:source')).toBe(true)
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
    // PR Mac jobs run self-hosted on checkout-local caches and restore nothing from GitHub's: no macOS seed fills the quota.
    expect(Object.values(warm.jobs).map(job => (job as { 'runs-on': string })['runs-on'])).not.toContain('macos-15')
  })

  it('splits the dependency store from Electron downloads and includes runtime compatibility in the store key', () => {
    const steps: Step[] = read('.github/actions/setup-community/action.yml').runs.steps
    const stores = steps.filter(step => step.uses === 'actions/cache/restore@v4')
    expect(stores).toHaveLength(2)
    expect(stores.map(step => step.with!.path)).toEqual([
      '${{ steps.cache-paths.outputs.pnpm-store }}', '${{ steps.cache-paths.outputs.electron }}',
    ])
    expect(stores[0].with!.key).toContain('${{ steps.node.outputs.node-version }}')
    expect(stores[0].with!.key).toContain("hashFiles('pnpm-lock.yaml')")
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
    for (const job of [...full.map(id => ci.jobs[id]), warm.jobs.unit, read('.github/workflows/ci-dev-linux.yml').jobs['linux-checks']]) {
      expect(setupOf(job).with?.electron).toBeUndefined()
      expect(setupOf(job).with?.['native-pnpm']).toBeUndefined()
    }
  })

  it('only publishes typecheck snapshots on dev pushes and shares the key with Source checks', () => {
    const consumer = read('.github/workflows/ci.yml').jobs.policy.steps as Step[]
    const producer = read('.github/workflows/ci-cache.yml').jobs.eslint.steps as Step[]
    const action = './.github/actions/typecheck'
    expect(consumer.find(step => step.uses === action)?.with).toEqual({
      'source-tree': '${{ steps.setup.outputs.source-tree }}',
    })
    expect(producer.find(step => step.uses === action)?.with).toEqual(consumer.find(step => step.uses === action)?.with)

    const steps = read('.github/actions/typecheck/action.yml').runs.steps as Step[]
    const restore = steps.find(step => step.uses === 'actions/cache/restore@v4')!
    const writers = steps.filter(step => /^actions\/cache(?:\/save)?@/.test(step.uses ?? ''))
    expect(writers).toHaveLength(1)
    expect(writers[0].uses).toBe('actions/cache/save@v4')
    expect(writers[0].with).toEqual({ path: restore.with!.path, key: restore.with!.key })
    expect(runs(writers[0], 'push', 'refs/heads/dev')).toBe(true)
    expect(runs(writers[0], 'push', 'refs/heads/main')).toBe(false)
    expect(runs(writers[0], 'pull_request', 'refs/pull/123/merge')).toBe(false)
    expect(runs(writers[0], 'workflow_dispatch', 'refs/heads/dev')).toBe(false)
    expect(JSON.stringify(steps)).toContain("hashFiles('pnpm-lock.yaml',")
    expect(JSON.stringify(steps)).toContain("'tsconfig*.json'")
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
