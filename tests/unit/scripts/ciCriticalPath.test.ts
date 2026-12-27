import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import YAML from 'yaml'
import { browserShardPlan } from '../../../scripts/test-infra/vitest-browser-shard-plan.mjs'

type Step = { name?: string; id?: string; run?: string; uses?: string; if?: string; env?: Record<string, string> }
const roots: string[] = []
afterEach(() => { roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })) })
const steps = (action: string): Step[] => YAML.parse(readFileSync('.github/actions/' + action + '/action.yml', 'utf8')).runs.steps
function due(step: Step, local: boolean, sourceKey = '') {
  return Function('return (' + (step.if ?? 'true')
    .replace(/steps\.[\w-]+\.outputs\.local-cache/g, JSON.stringify(String(local)))
    .replace(/steps\.[\w-]+\.outputs\.cache-hit/g, "'false'")
    .replaceAll('steps.source-node-key.outputs.key', JSON.stringify(sourceKey))
    .replaceAll('inputs.container-image', "''").replaceAll('inputs.save-cache', "'true'").replaceAll('inputs.electron', "'true'")
    .replaceAll('github.event_name', "'push'").replaceAll('github.ref', "'refs/heads/dev'") + ')')() as boolean
}

it.each([
  ['self-hosted', 'macOS', true, false], ['github-hosted', 'macOS', false, false],
  ['self-hosted', 'Linux', false, false], ['github-hosted', 'Linux', false, false],
  ['github-hosted', 'Linux', false, true],
] as const)('uses the right cache and frozen install for %s / %s (local=%s, native=%s)', (environment, os, local, native) => {
  const root = mkdtempSync(join(tmpdir(), 'ci-local-')); roots.push(root)
  const pnpm = join(root, 'pnpm'), output = join(root, 'output'), envFile = join(root, 'env'), argsFile = join(root, 'args')
  writeFileSync(pnpm, '#!/bin/sh\nif [ "$3" = --version ]; then echo "Version 1.59.1"; else printf "%s\\n" "$@" > "$PNPM_ARGS_FILE"; fi\n')
  chmodSync(pnpm, 0o755)
  const env = { ...process.env, PATH: root + ':' + process.env.PATH, RUNNER_ENVIRONMENT: environment, RUNNER_OS: os, GITHUB_WORKSPACE: root, GITHUB_OUTPUT: output, GITHUB_ENV: envFile, PNPM_ARGS_FILE: argsFile, NATIVE_PNPM: String(native) }
  for (const action of ['setup-community', 'setup-playwright']) {
    writeFileSync(output, ''); writeFileSync(envFile, '')
    const all = steps(action), prepare = all.find(step => step.id === (action === 'setup-community' ? 'cache-paths' : 'playwright'))!
    execFileSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', prepare.run!], { env })
    expect(readFileSync(output, 'utf8')).toContain('local-cache=' + String(local))
    expect(readFileSync(envFile, 'utf8').includes('.ci-cache/')).toBe(!local)
    const caches = all.filter(step => step.uses?.startsWith('actions/cache'))
    for (const cache of caches) {
      const usesInstalledTree = cache.if?.includes('steps.source-node-key.outputs.key')
      expect(due(cache, local, native ? 'source-key' : '')).toBe(usesInstalledTree ? native : !local)
    }
    if (action === 'setup-community') {
      const outputs = new Map(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=', 2) as [string, string]))
      expect(outputs.get('pnpm-key-prefix')).toBe(native ? 'community-pnpm-native-v1' : 'community-pnpm-v2')
      expect(outputs.get('pnpm-cpu')).toBe(native ? process.arch : undefined)
      const install = all.filter(step => step.run?.startsWith('pnpm install') && due(step, local))
      expect(install).toHaveLength(1)
      execFileSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', install[0].run!], {
        env: { ...env, PNPM_CPU: outputs.get('pnpm-cpu') ?? '' },
      })
      expect(readFileSync(argsFile, 'utf8').trim().split('\n')).toEqual([
        'install', '--frozen-lockfile', '--prefer-offline', ...(native ? [`--cpu=${process.arch}`] : []),
        ...(!local ? ['--store-dir', join(root, '.ci-cache/pnpm')] : []),
      ])
      const bootstrap = all.find(step => step.run?.includes('seed-community-caches.mjs'))!
      expect(due(bootstrap, local)).toBe(!local)
    }
  }
})

it.each([2, 3, 4])('partitions the complete browser project exactly once across %i CI groups, independent of runner core count', groups => {
  const plans = Array.from({ length: groups }, (_, i) => browserShardPlan(['--project', 'session-browser', '--shard-group=' + (i + 1) + '/' + groups, '--shards-per-group=4'], i + 1))
  for (const plan of plans) { expect(plan.args).toEqual(['--project', 'session-browser']); expect(plan.total).toBe(4) }
  expect(plans.flatMap(plan => plan.shards)).toEqual(Array.from({ length: groups * 4 }, (_, i) => ({ index: i + 1, total: groups * 4 })))
})
it('preserves local automatic sharding and targeted single-process runs', () => {
  expect(browserShardPlan(['--project', 'session-browser'], 4).shards).toHaveLength(4)
  expect(browserShardPlan(['--project', 'session-browser', 'one.test.ts'], 8).shards).toEqual([{ index: 1, total: 1 }])
  expect(browserShardPlan(['--project', 'session-browser'], 32).shards).toHaveLength(16)
})
it.each([
  ['--shard-group=1/2'], ['--shards-per-group=4'], ['--shard-group=0/2', '--shards-per-group=4'],
  ['--shard-group=3/2', '--shards-per-group=4'], ['--shard-group=1/2', '--shards-per-group=9'],
  ['--shard-group=1/2', '--shards-per-group=4', 'one.test.ts'],
  ['--shard-group=1/2', '--shards-per-group=4', '--shard=1/3'],
  ['--shard-group=1/2', '--shard-group=2/2', '--shards-per-group=4'],
])('rejects ambiguous or incomplete browser groups %j', (...args) => {
  expect(() => browserShardPlan(['--project', 'session-browser', ...args], 4)).toThrow()
})
it('runs four browser groups on separate CI jobs without enabling unverified browser module caching', () => {
  const job = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8')).jobs['session-browser']
  expect(job.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2, 3, 4] } })
  expect(job.name).toBe('Session browser project (${{ matrix.shard }}/4)')
  expect(job.steps.find((step: Step) => step.run?.includes('vitest-browser-shards.mjs')).run)
    .toContain('--shard-group=${{ matrix.shard }}/4 --shards-per-group=4')
  expect(job.env?.GUGU_VITEST_MODULE_CACHE).not.toBe('1')
})

function browserCliFixture() {
  const root = mkdtempSync(join(tmpdir(), 'browser-groups-')); roots.push(root)
  mkdirSync(join(root, 'node_modules/vitest'), { recursive: true })
  mkdirSync(join(root, 'trace'))
  writeFileSync(join(root, 'node_modules/vitest/vitest.mjs'), [
    "import { writeFileSync } from 'node:fs'",
    "const args = process.argv.slice(2), shard = args.find(arg => arg.startsWith('--shard=')).slice(8)",
    "writeFileSync(process.env.TRACE_DIR + '/' + shard.replace('/', '-') + '.json', JSON.stringify(args))",
    "process.exit(shard === process.env.FAIL_SHARD ? 7 : 0)",
  ].join('\n'))
  return { root, env: { ...process.env, TRACE_DIR: join(root, 'trace') } }
}
it('the real CLI dispatches every global shard once without passing group options to Vitest', () => {
  const { root, env } = browserCliFixture()
  for (const group of [1, 2, 3, 4]) {
    const output = execFileSync(process.execPath, [resolve('scripts/test-infra/vitest-browser-shards.mjs'), '--project', 'session-browser', '--shard-group=' + group + '/4', '--shards-per-group=4'], { cwd: root, env, encoding: 'utf8' })
    expect(output).toContain('browser shards: 4/4 passed')
  }
  const traces = readdirSync(join(root, 'trace')).sort((a, b) => parseInt(a) - parseInt(b))
  expect(traces).toEqual(Array.from({ length: 16 }, (_, i) => (i + 1) + '-16.json'))
  for (const file of traces) expect(JSON.parse(readFileSync(join(root, 'trace', file), 'utf8')))
    .toEqual(['run', '--project', 'session-browser', '--shard=' + file.replace('-16.json', '/16')])
})
it('the real CLI keeps a failed shard fatal for its CI group', () => {
  const { root, env } = browserCliFixture()
  try {
    execFileSync(process.execPath, [resolve('scripts/test-infra/vitest-browser-shards.mjs'), '--project', 'session-browser', '--shard-group=4/4', '--shards-per-group=4'], { cwd: root, env: { ...env, FAIL_SHARD: '15/16' }, encoding: 'utf8' })
    throw new Error('A failed shard must not pass the group')
  } catch (error) {
    expect(error).toMatchObject({ status: 1 })
    expect((error as { stdout: string }).stdout).toContain('failed: 15/16')
  }
})

it('fits the full PR plus existing dev background work in the 20-hosted-job budget', () => {
  const ci = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
  const warm = YAML.parse(readFileSync('.github/workflows/ci-cache.yml', 'utf8'))
  const units = ci.jobs.unit.strategy.matrix.shard
  expect(units).toEqual([1, 2, 3])
  expect(ci.jobs.unit.steps.find((step: Step) => step.run?.includes('vitest run')).run).toContain('--shard=${{ matrix.shard }}/3')
  expect(warm.jobs.unit.strategy.matrix.shard).toEqual(units)
  // Every cache stage runs even after an earlier failure, but never overlaps it.
  expect(warm.jobs.unit.needs).toBe('eslint')
  expect(warm.jobs.unit.if).toBe('always()')
  expect(warm.jobs.unit.strategy['max-parallel']).toBe(1)
  // Each reusable Mac call uses one hosted route, then at most one hosted fork child.
  const jobs = Object.entries(ci.jobs) as [string, { uses?: string; strategy?: { matrix?: { shard?: number[] } } }][]
  const common = jobs.filter(([id]) => !['changes', 'gate', 'unit', 'unit-mac'].includes(id))
    .reduce((sum, [, job]) => sum + (job.strategy?.matrix?.shard?.length ?? 1), 0)
  // Fork PRs use three hosted shards. Internal PRs use one hosted route and run the shards on mac1.
  expect(common + units.length).toBe(16)
  expect(common + 1).toBe(14)
  const peak = Math.max(common + units.length, common + 1)
  expect(peak + 1 /* serial cache producer */).toBeLessThanOrEqual(20)
})


it('only persistent Mac checkouts preserve caches, without changing either immutable route or payload', () => {
  const actionSteps = steps('setup-community')
  const clean = actionSteps.find(step => step.name === 'Clean source while preserving checkout-local dependency caches')!
  expect(clean.if).toBe("runner.environment == 'self-hosted' && runner.os == 'macOS'")
  expect(actionSteps.indexOf(clean)).toBeLessThan(actionSteps.findIndex(step => step.uses === 'pnpm/action-setup@v4'))
  for (const [file, sha, id] of [
    ['ci-mac-build.yml', '499a1ee16cb7650190e8a7869bec59e4f4ee9f22', 'build'],
    ['ci-mac-session.yml', '0970e2e3af61985a54bedd313278f72673ccc493', 'session'],
  ]) {
    const path = '.github/workflows/' + file
    const current = YAML.parse(readFileSync(path, 'utf8'))
    const previous = YAML.parse(execFileSync('git', ['show', sha + ':' + path], { encoding: 'utf8' }))
    // Same-repository PRs, hand-started runs and pushes use the ordinary mac1 CI runners.
    for (const step of previous.jobs.route.steps) if (step.run) step.run = step.run.replace("const runner = trusted ? ['self-hosted', 'macOS', 'gugu-public-ci'] : ['macos-15'];\n", "// Starting a run by hand or pushing needs write access to this repository, as a same-repository PR does.\nconst written = ['workflow_dispatch', 'push'].includes(process.env.CALLER_EVENT_NAME)\n  && process.env.CALLER_REPOSITORY === canonical\n  && process.env.CALLER_REPOSITORY_ID === String(canonicalId)\n  && process.env.CALLER_WORKFLOW_REF === canonical + '/.github/workflows/ci.yml@' + process.env.CALLER_REF;\nconst runner = trusted || written ? ['self-hosted', 'macOS', 'ARM64', 'gugu-ci'] : ['macos-15'];\n")
    const checkout = current.jobs[id].steps.find((step: Step) => step.uses === 'actions/checkout@v4')
    expect(checkout.with.clean).toBe("${{ runner.environment != 'self-hosted' }}")
    delete checkout.with.clean
    // The route starts only when the child it routes is due (the same caller input as the child's own condition).
    expect(current.jobs.route.if).toBe(current.jobs[id].if)
    delete current.jobs.route.if
    if (id === 'build') {
      // The Mac build keeps only its macOS-specific payload: darwin tool bundles and the native rebuild.
      const build = previous.jobs.build
      delete build.env
      build.steps[build.steps.findIndex((step: Step) => step.run === 'pnpm build:app:ci')] = { run: 'pnpm build:vendor' }
      // The Mac app ships a pinned tmux build, so this job no longer copies one installed from Homebrew.
      build.steps = build.steps.filter((step: Step) => step.run !== 'command -v tmux || brew install tmux')
      // Last, and only when native code changed (or on a manual run), it compiles the Swift mac helper once.
      previous.on.workflow_call.inputs['native-required'] = {
        description: 'Original changes decision for native code; never grants runner access.', required: true, type: 'string',
      }
      build.steps.push({
        name: 'Compile the Swift mac helper', if: "${{ inputs.native-required == 'true' }}", run: 'node scripts/build/build-mac-native.mjs',
      })
    } else {
      // The remote screen's direct-video helper is gone: no Go toolchain, no helper build, none of its tests.
      const gone = ['Prepare native projection factory tools', 'Native image factory through H264 and actual Chromium']
      previous.jobs.session.steps = previous.jobs.session.steps.filter((step: Step) =>
        !step.uses?.startsWith('actions/setup-go@') && !gone.includes(step.name ?? ''))
      const handoff = previous.jobs.session.steps.find((step: Step) => step.name === 'Native browser handoff and page protocol in real Electron')!
      handoff.run = handoff.run!.replace(' apps/desktop/electron/session/main/core/extensions/projection-image.real-electron.test.ts', '')
      for (const step of previous.jobs.session.steps.slice(5)) step.if = "github.event_name == 'workflow_dispatch'"
      // The pull request tests read the job's own empty home; the runner's home comes back right after them.
      const steps = current.jobs.session.steps
      for (const [name, run] of [
        ["Give the tests the job's own home", 'printf \'%s\\n\' "GUGU_RUNNER_HOME=$HOME" "HOME=$GUGU_HOME" >> "$GITHUB_ENV"'],
        ["Give the later steps the runner's home back", 'printf \'%s\\n\' "HOME=$GUGU_RUNNER_HOME" >> "$GITHUB_ENV"'],
      ]) {
        const index = steps.findIndex((step: Step) => step.name === name)
        expect(steps[index].run).toBe(run)
        steps.splice(index, 1)
      }
      // Its vitest shares the mac1 cores with the other jobs running there, right after the community setup.
      const share = steps.findIndex((step: Step) => step.uses === './.github/actions/share-mac1-ci-cores')
      expect(steps[share - 1].uses).toBe('./.github/actions/setup-community')
      steps.splice(share, 1)
    }
    expect(current).toEqual(previous)
  }
})

it('build:vendor is the macOS-specific prefix that build:app and build:app:ci share', () => {
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts
  expect(scripts['build:vendor'].split(' && ')).toEqual(['tmux', 'acp', 'mise', 'frpc', 'cc-switch'].map(name => 'pnpm build:' + name))
  for (const name of ['build:app', 'build:app:ci']) expect(scripts[name].split(' && ').slice(0, 2)).toEqual(['pnpm preflight:env', 'pnpm build:vendor'])
})

it.each([false, true])('the real cleanup removes stale source but preserves nested dependencies and external files (symlink=%s)', linked => {
  const parent = mkdtempSync(join(tmpdir(), 'checkout-clean-')); roots.push(parent)
  const root = join(parent, 'checkout with spaces'), outside = join(parent, 'outside')
  mkdirSync(root); mkdirSync(outside)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, stdio: 'pipe' })
  git('init', '-q'); writeFileSync(join(root, 'tracked.ts'), 'original')
  git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
  // checkout@v4 force-checks out the requested ref even with clean:false.
  writeFileSync(join(root, 'tracked.ts'), 'dirty'); git('checkout', '--force', 'HEAD')
  writeFileSync(join(outside, 'sentinel'), 'outside')
  if (linked) symlinkSync(outside, join(root, 'node_modules'))
  else { mkdirSync(join(root, 'node_modules')); writeFileSync(join(root, 'node_modules/sentinel'), 'dependency') }
  for (const dir of ['packages/a/node_modules', '.ci-cache/pnpm', 'dist', 'not-node_modules']) mkdirSync(join(root, dir), { recursive: true })
  for (const file of ['packages/a/node_modules/sentinel', '.ci-cache/pnpm/sentinel', 'dist/old.js', 'not-node_modules/old.js', '.env.local', 'obsolete.ts']) writeFileSync(join(root, file), 'content')
  const clean = steps('setup-community').find(step => step.name === 'Clean source while preserving checkout-local dependency caches')!
  execFileSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', clean.run!], { env: { ...process.env, GITHUB_WORKSPACE: root } })
  expect(readFileSync(join(root, 'tracked.ts'), 'utf8')).toBe('original')
  expect(readFileSync(join(root, 'node_modules/sentinel'), 'utf8')).toBe(linked ? 'outside' : 'dependency')
  expect(readFileSync(join(root, 'packages/a/node_modules/sentinel'), 'utf8')).toBe('content')
  expect(readFileSync(join(root, '.ci-cache/pnpm/sentinel'), 'utf8')).toBe('content')
  expect(readFileSync(join(outside, 'sentinel'), 'utf8')).toBe('outside')
  for (const file of ['dist', 'not-node_modules', '.env.local', 'obsolete.ts']) expect(readdirSync(root)).not.toContain(file)
  // A misbound nested directory must fail before git clean can affect its parent repo.
  mkdirSync(join(root, 'nested')); writeFileSync(join(root, 'must-stay.ts'), 'sentinel')
  expect(() => execFileSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', clean.run!], { env: { ...process.env, GITHUB_WORKSPACE: join(root, 'nested') }, stdio: 'pipe' })).toThrow()
  expect(readFileSync(join(root, 'must-stay.ts'), 'utf8')).toBe('sentinel')
})
