import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { deriveCheckProfiles, evaluateCheckSnapshots } from '../../../scripts/ci/check-verdict.mts'
import { auditChangedSpecExecution, collectAutomaticRunnerCommands, loadCoverageWorkflowInventory } from '../../../scripts/ci/ci-spec-coverage.mts'

const source = readFileSync('.github/workflows/ci.yml', 'utf8')
const ci = YAML.parse(source)
const entries = [loadCoverageWorkflowInventory(process.cwd()).find(entry => entry.path === '.github/workflows/ci.yml')!]
const reusableWorkflows = Object.fromEntries(Object.values(ci.jobs)
  .filter(job => (job as { uses?: string }).uses)
  .map(job => {
    const use = (job as { uses: string }).uses
    const [path, sha] = use.replace('GUYI-AI/gugu/', '').split('@')
    return [use, { path, source: execFileSync('git', ['show', `${sha}:${path}`], { encoding: 'utf8' }) }]
  }))
const profiles = deriveCheckProfiles([{
  id: 'pr', type: 'pull_request', action: 'synchronize', baseRef: 'dev',
  changedPaths: ['README.md'], inventoryRef: 'fixture',
  workflows: [{ path: '.github/workflows/ci.yml', source, reusableWorkflows }],
}])
const browserJobs = ['session-browser', 'web-smoke']
const fullRunTests = ['session-db', 'supabase-contract']
const dueTests = ['unit', 'unit-mac', ...fullRunTests, ...browserJobs]
// `db` and `contract` follow `full` unless given: the classifier turns both on whenever full is.
function gate(tests: string, overrides: Record<string, string> = {}, full = tests, mac = 'false', hosted = tests, browser = 'false',
  switches: { db?: string, contract?: string, ios?: string } = {}) {
  const outputs: Record<string, string> = { tests, full, browser, 'unit-mac': mac, 'unit-hosted': hosted,
    db: switches.db ?? full, contract: switches.contract ?? full, ios: switches.ios ?? 'false' }
  const step = ci.jobs.gate.steps[0].run.replace(/\$\{\{\s*needs\.([\w-]+)\.(result|outputs\.[\w-]+)\s*\}\}/g,
    (_: string, id: string, property: string) => property === 'result' ? (overrides[id] ?? 'success')
      : outputs[property.slice('outputs.'.length)])
  return spawnSync('/bin/bash', ['-e', '-c', step], { env: { PATH: '/usr/bin:/bin' } }).status
}

describe('documentation/mobile filtering with immutable Mac calls', () => {
  it('keeps the Mac calls unconditional with exact pins and original changes inputs', () => {
    for (const [id, key, input, sha] of [
      ['session-db', 'db', 'tests-required', '98ec194b70808909f409f95f0aefd4b0b400372a'],
      ['desktop-build-mac', 'desktop-mac', 'build-required', '5aa32f9132b75f7631a863b3ebcf743f49890433'],
    ]) {
      expect(ci.jobs[id].if).toBeUndefined()
      expect(ci.jobs[id].uses).toBe(`GUYI-AI/gugu/.github/workflows/${id === 'session-db' ? 'ci-mac-session' : 'ci-mac-build'}.yml@${sha}`)
      expect(ci.jobs[id].with[input]).toBe(`\${{ needs.changes.outputs.${key} }}`)
    }
    expect(ci.jobs['unit-mac'].if).toBeUndefined()
    expect(ci.jobs['unit-mac'].uses).toBe('GUYI-AI/gugu/.github/workflows/ci-mac-unit.yml@98ec194b70808909f409f95f0aefd4b0b400372a')
    expect(ci.jobs['unit-mac'].with).toEqual({ 'tests-required': '${{ needs.changes.outputs.unit-mac }}' })
    expect(ci.jobs['desktop-build-mac'].with['native-required']).toBe('${{ needs.changes.outputs.native }}')
    expect(ci.jobs['ios-tests'].if).toBeUndefined()
    expect(ci.jobs['ios-tests'].uses).toBe('GUYI-AI/gugu/.github/workflows/ci-mac-ios.yml@b4d806ed6c9aa5f2260353604e2a80081d6431ac')
    expect(ci.jobs['ios-tests'].with).toEqual({ 'tests-required': '${{ needs.changes.outputs.ios }}' })
  })
  it('routes hosted unit work after classification and leaves full-run jobs job-gated', () => {
    const unit = ci.jobs.unit
    expect(unit.if).toBe("needs.changes.outputs.unit-hosted == 'true'")
    expect(unit.needs).toBe('changes')
    expect(unit.strategy.matrix.shard).toEqual([1, 2, 3])
    expect(unit.strategy['fail-fast']).toBe(false)
    expect(unit.steps[0]).toEqual({ uses: 'actions/checkout@v4' })
    expect(unit.steps.every((step: { if?: string }) => step.if === undefined)).toBe(true)
    // Full-run test jobs are skipped at job level, so an ordinary PR starts no runner for them.
    expect(ci.jobs['supabase-contract'].if).toBe("needs.changes.outputs.contract == 'true'")
    for (const id of browserJobs) expect(ci.jobs[id].if).toBe("needs.changes.outputs.browser == 'true'")
    expect(ci.jobs['web-smoke'].strategy).toBeUndefined()
  })
  it('skips each Mac callee route with the same caller input its child requires', () => {
    for (const [id, input] of [['desktop-build-mac', 'build-required'], ['session-db', 'tests-required'], ['ios-tests', 'tests-required']]) {
      const callee = reusableWorkflows[ci.jobs[id].uses]
      const jobs = YAML.parse(callee.source).jobs
      expect(jobs.route.if).toBe(`\${{ inputs.${input} == 'true' }}`)
      expect(Object.values(jobs).filter(job => (job as { needs?: string }).needs === 'route')
        .every(job => (job as { if?: string }).if === `\${{ inputs.${input} == 'true' }}`)).toBe(true)
    }
  })
  it('keeps the Mac-specific checks and sends portable session work to the existing Ubuntu jobs', () => {
    const session = YAML.parse(reusableWorkflows[ci.jobs['session-db'].uses].source).jobs.session
    const workloads = session.steps.filter((step: { run?: string }) => step.run?.startsWith('pnpm exec vitest'))
    expect(workloads.filter((step: { if?: string }) => !step.if).map((step: { run: string }) => step.run)).toEqual([
      expect.stringContaining('--project tooling tests/unit/scripts/macDockTile.test.ts'),
      expect.stringContaining('--project gugu --project session-main --project session-packages'),
    ])
    expect(session.steps.at(-1)).toMatchObject({
      if: "github.event_name == 'workflow_dispatch'",
      env: { GUGU_BROWSER_REAL_ELECTRON: expect.stringContaining('Electron.app') },
    })
    expect(ci.jobs.tooling['runs-on']).toBe('ubuntu-24.04')
    expect(ci.jobs.tooling.steps.at(-1)).toMatchObject({
      if: "needs.changes.outputs.db == 'true'",
      run: 'pnpm exec vitest run --project session-main-db --project session-migrations',
    })
    const browser = ci.jobs['session-browser']
    expect(browser['runs-on']).toBe('ubuntu-24.04')
    expect(browser.steps).toContainEqual(expect.objectContaining({
      run: 'pnpm exec vitest run --project session-chat-ui-browser --shard=${{ matrix.shard }}/4',
      shell: 'bash .github/actions/setup-playwright/run-in-container.sh {0}',
    }))
    const browserSkipped = Object.fromEntries(browserJobs.map(id => [id, 'skipped']))
    expect(gate('true', browserSkipped)).toBe(0)
    for (const id of browserJobs) {
      expect(gate('true', { [id]: 'failure' })).toBe(1)
      expect(gate('true', { [id]: 'skipped' }, 'true', 'false', 'true', 'true')).toBe(1)
    }
  })
  it('runs Source checks only on the hosted job; the Mac callee runs unit tests only', () => {
    const mac = YAML.parse(reusableWorkflows[ci.jobs['unit-mac'].uses].source).jobs
    expect(Object.keys(mac).sort()).toEqual(['route', 'unit'])
    expect(mac.route.if).toBe("${{ inputs.tests-required == 'true' }}")
    expect(mac.unit.if).toBe(mac.route.if)
    expect(ci.jobs.policy.if).toBeUndefined()
    expect(ci.jobs.policy['runs-on']).toBe('ubuntu-24.04')
  })
  it('rejects a failed or skipped Source checks job, even on docs-only PRs', () => {
    const skipped = Object.fromEntries(dueTests.map(id => [id, 'skipped']))
    expect(gate('false', skipped)).toBe(0)
    for (const result of ['skipped', 'failure', 'cancelled', '']) expect(gate('false', { ...skipped, policy: result })).toBe(1)
    expect(gate('true', { policy: 'failure', unit: 'skipped' }, 'true', 'true')).toBe(1)
  })
  it('rejects a failed/cancelled/skipped required test, including each Mac payload, on full runs', () => {
    expect(gate('true')).toBe(0)
    for (const id of ['unit', ...fullRunTests]) for (const result of ['failure', 'cancelled', 'skipped', '']) {
      expect(gate('true', { [id]: result })).toBe(1)
    }
  })
  it('requires the unit shards on other source PRs and accepts only success or designed skips for the rest', () => {
    expect(gate('true', Object.fromEntries(fullRunTests.map(id => [id, 'skipped'])), 'false')).toBe(0)
    for (const result of ['failure', 'cancelled', 'skipped', '']) expect(gate('true', { unit: result }, 'false')).toBe(1)
    for (const id of fullRunTests) for (const result of ['failure', 'cancelled', '']) {
      expect(gate('true', { [id]: result }, 'false')).toBe(1)
    }
    for (const value of ['', 'unknown', 'TRUE']) expect(gate('true', {}, value)).toBe(1)
  })
  it('requires the database and contract jobs whenever their own switch is on, also without a full run', () => {
    const skippedRest = Object.fromEntries(fullRunTests.map(id => [id, 'skipped']))
    for (const [id, key] of [['session-db', 'db'], ['supabase-contract', 'contract']] as const) {
      const run = (overrides: Record<string, string>, value: string) =>
        gate('true', { ...skippedRest, ...overrides }, 'false', undefined, undefined, undefined, { [key]: value })
      expect(run({ [id]: 'success' }, 'true')).toBe(0)
      for (const result of ['failure', 'cancelled', 'skipped', '']) expect(run({ [id]: result }, 'true')).toBe(1)
      for (const value of ['', 'unknown', 'TRUE']) expect(run({}, value)).toBe(1)
    }
  })
  it('requires the iOS tests whenever their switch is on', () => {
    const run = (result: string, ios: string) => gate('true', { 'ios-tests': result }, 'false', undefined, undefined, undefined, { ios })
    expect(run('success', 'true')).toBe(0)
    for (const result of ['failure', 'cancelled', 'skipped', '']) expect(run(result, 'true')).toBe(1)
    expect(run('skipped', 'false')).toBe(0)
    for (const value of ['', 'unknown', 'TRUE']) expect(run('success', value)).toBe(1)
  })
  it('requires the selected Mac unit checks and rejects invalid routing flags', () => {
    expect(gate('true', {}, 'true', 'true')).toBe(0)
    expect(gate('true', { unit: 'skipped' }, 'true', 'true')).toBe(1)
    for (const result of ['failure', 'cancelled', 'skipped', '']) {
      expect(gate('true', { 'unit-mac': result }, 'true', 'true')).toBe(1)
    }
    for (const [tests, hosted, mac] of [
      ['true', 'false', 'false'], ['true', 'false', 'true'], ['false', 'true', 'false'],
      ['false', 'false', 'true'], ['true', '', 'true'],
    ]) expect(gate(tests, {}, 'false', mac, hosted)).toBe(1)
  })
  it('accepts only success or designed skips for docs, retaining the classifier and policy gates', () => {
    expect(gate('false', Object.fromEntries(dueTests.map(id => [id, 'skipped'])))).toBe(0)
    for (const id of [...dueTests, 'changes', 'policy']) for (const result of ['failure', 'cancelled']) {
      expect(gate('false', { [id]: result })).toBe(1)
    }
    for (const result of ['skipped', '']) for (const id of ['changes', 'policy']) expect(gate('false', { [id]: result })).toBe(1)
    for (const value of ['', 'unknown', 'TRUE']) expect(gate(value)).toBe(1)
  })
  it('validates packaging decisions and every due result, without changing the original hosted build payload', () => {
    const step = ci.jobs.gate.steps[1]
    const base = {
      BUILD_DUE: 'true', DESKTOP_LINUX_DUE: 'true', DESKTOP_MAC_DUE: 'true', ANDROID_DUE: 'true',
      RENDERER_BUILD: 'success', DESKTOP_BUILD_LINUX: 'success', DESKTOP_BUILD_MAC: 'success', ANDROID_BUILD: 'success',
    }
    const run = (env: Record<string, string>) => spawnSync('/bin/bash', ['-e', '-c', step.run], { env: { PATH: '/usr/bin:/bin', ...base, ...env } }).status
    expect(run({})).toBe(0)
    for (const key of ['RENDERER_BUILD', 'DESKTOP_BUILD_LINUX', 'DESKTOP_BUILD_MAC', 'ANDROID_BUILD']) {
      for (const result of ['failure', 'cancelled', 'skipped', '']) expect(run({ [key]: result })).toBe(1)
    }
    const notDue = { BUILD_DUE: 'false', DESKTOP_LINUX_DUE: 'false', DESKTOP_MAC_DUE: 'false', ANDROID_DUE: 'false' }
    expect(run({ ...notDue, RENDERER_BUILD: 'skipped', DESKTOP_BUILD_LINUX: 'skipped', ANDROID_BUILD: 'skipped' })).toBe(0)
    for (const key of Object.keys(notDue)) for (const value of ['', 'invalid']) expect(run({ [key]: value })).toBe(1)
    for (const key of ['RENDERER_BUILD', 'DESKTOP_BUILD_LINUX', 'DESKTOP_BUILD_MAC', 'ANDROID_BUILD']) {
      for (const result of ['failure', 'cancelled']) expect(run({ ...notDue, [key]: result })).toBe(1)
    }
  })
  it('requires every registered check, even for docs-only paths', () => {
    const runs = profiles.flatMap(profile => profile.checks).map((name, index) => ({
      id: index, event: 'pull_request', name, status: 'completed', conclusion: 'success',
      outputs: name === 'Detect changed areas' ? { ios: 'false', tests: 'false', full: 'false', browser: 'false', 'unit-hosted': 'false', 'unit-mac': 'false', build: 'false', 'desktop-linux': 'false', 'desktop-mac': 'false', android: 'false', db: 'false', contract: 'false' } : undefined,
    }))
    const filtered = profiles[0].pathFiltered ?? {}
    for (const run of runs) if (filtered[run.name]) run.conclusion = 'skipped'
    expect(evaluateCheckSnapshots(profiles, [runs, runs]).verdict).toBe('GREEN')
    for (const name of Object.keys(filtered)) {
      const missing = runs.filter(run => run.name !== name)
      expect(evaluateCheckSnapshots(profiles, [missing, missing]).verdict).toBe('INCOMPLETE')
    }
    const noMarker = runs.map(run => ({ ...run, outputs: undefined }))
    expect(evaluateCheckSnapshots(profiles, [noMarker, noMarker]).verdict).toBe('RED')
  })
  it('is GREEN on a source PR only when the skipped jobs are exactly the ones full=false (and db/contract) left out', () => {
    const outputs = (full: string) => ({ ios: 'false', tests: 'true', full, browser: 'false', 'unit-hosted': 'true', 'unit-mac': 'false', build: 'false', 'desktop-linux': 'false', 'desktop-mac': 'false', android: 'false', db: full, contract: full })
    const filtered = profiles[0].pathFiltered ?? {}
    const runsFor = (full: string) => profiles.flatMap(profile => profile.checks).map((name, index) => ({
      id: index, event: 'pull_request', name, status: 'completed',
      conclusion: filtered[name] && !['unit-hosted', 'tests'].includes(filtered[name].output) ? 'skipped' : 'success',
      outputs: name === 'Detect changed areas' ? outputs(full) : undefined,
    }))
    // session-db's route and child follow db, supabase-contract contract; no test job follows full alone any more.
    expect(Object.values(filtered).filter(filter => filter.output === 'full')).toHaveLength(0)
    expect(Object.values(filtered).filter(filter => filter.output === 'db')).toHaveLength(2)
    expect(Object.values(filtered).filter(filter => filter.output === 'contract')).toHaveLength(1)
    expect(Object.values(filtered).filter(filter => filter.output === 'browser')).toHaveLength(5)
    expect(Object.values(filtered).filter(filter => filter.output === 'ios')).toHaveLength(2)
    expect(evaluateCheckSnapshots(profiles, [runsFor('false'), runsFor('false')]).verdict).toBe('GREEN')
    expect(evaluateCheckSnapshots(profiles, [runsFor('true'), runsFor('true')]).verdict).toBe('RED')
  })
  it('collects every source test command through the docs and full-run guards', () => {
    const shards = Array.from({ length: 3 }, (_, i) => `--shard=${i + 1}/3`)
    for (const [changedPath, full] of [
      ['tests/integration/next.test.ts', false],
      ['apps/desktop/src/App.tsx', false],
      ['tests/e2e/ci/local/next.spec.ts', true],
      ['.github/workflows/ci.yml', true],
      ['pnpm-lock.yaml', true],
    ] as const) {
      const commands = collectAutomaticRunnerCommands({ workflows: entries, changedPaths: [changedPath], packageScripts: {} })
      expect(commands.some(command => command.job === 'session-db/session' && command.args.includes('tooling'))).toBe(full)
      expect(commands.some(command => command.job === 'tooling' && command.args.includes('session-main-db'))).toBe(full)
      expect(commands.some(command => command.job === 'web-smoke' || command.args.includes('session-chat-ui-browser'))).toBe(false)
      const units = commands.filter(command => command.job === 'unit')
      expect(units.map(command => command.args.find(arg => arg.startsWith('--shard='))).sort()).toEqual(shards)
    }
    // A database test turns on the session database job without a full run.
    const db = collectAutomaticRunnerCommands({ workflows: entries, packageScripts: {},
      changedPaths: ['apps/desktop/electron/session/main/core/automations/agent-schedules.db.test.ts'] })
    expect(db.some(command => command.job === 'tooling' && command.args.includes('session-main-db'))).toBe(true)
    expect(db.some(command => command.job === 'web-smoke')).toBe(false)
    const manual = collectAutomaticRunnerCommands({ workflows: entries, changedPaths: [], packageScripts: {}, event: 'workflow_dispatch' })
    const chat = manual.filter(command => command.job === 'session-browser' && command.args.includes('session-chat-ui-browser'))
    expect(chat.map(command => command.args.at(-1)).sort()).toEqual([1, 2, 3, 4].map(i => `--shard=${i}/4`))
  })
  it('shares the mac1 cores among its runners before any Mac vitest step', () => {
    const action = YAML.parse(readFileSync('.github/actions/share-mac1-ci-cores/action.yml', 'utf8'))
    const share = action.runs.steps[0]
    expect(share.if).toBe("runner.environment == 'self-hosted'")
    // The share is the running jobs on the machine at start, counted from their worker processes, never a fixed number.
    expect(share.run).toContain("pgrep -af 'Runner.Worker'")
    expect(share.run).toContain('slots=$(( (2 * busy + 2) / 3 ))')
    expect(share.run).toContain('GUGU_CI_SLOT_COUNT=$slots')
    for (const [file, job] of [['ci-mac-unit.yml', 'unit'], ['ci-mac-session.yml', 'session']] as const) {
      const steps: Array<{ uses?: string; run?: string }> = YAML.parse(readFileSync(`.github/workflows/${file}`, 'utf8')).jobs[job].steps
      const shared = steps.findIndex(step => step.uses === './.github/actions/share-mac1-ci-cores')
      const firstVitest = steps.findIndex(step => step.run?.includes('vitest'))
      expect(shared, `${file} ${job}`).toBeGreaterThanOrEqual(0)
      expect(shared, `${file} ${job}`).toBeLessThan(firstVitest)
    }
  })
  it('derives all Mac checks and requires spec discovery on both unit routes', () => {
    expect(profiles[0].checks.filter(name => name.startsWith('macOS unit tests / ')).sort())
      .toEqual(['macOS unit tests / Route', 'macOS unit tests / Unit tests'])
    const spec = 'tests/integration/canonical.fixture.test.ts'
    const inputs = { workflows: entries, changedPaths: [spec], packageScripts: {} }
    const commands = collectAutomaticRunnerCommands({ ...inputs, unitRoute: 'unit-mac' })
    const local = commands.filter(command => command.job === 'unit-mac/unit')
    expect(local).toHaveLength(1)
    // The mac1 runners share the machine's cores (.github/actions/share-mac1-ci-cores), not a per-job budget.
    expect(local[0].env.GUGU_CI_WORKER_BUDGET).toBeUndefined()
    expect(local[0].args.some(arg => arg.startsWith('--shard'))).toBe(false)
    expect(commands.filter(command => command.job === 'unit')).toHaveLength(3)
    for (const target of ['deviceActions', 'claude-credential-store', 'browser-cookie-import', 'copilot/subscription', 'fs-watch']) {
      expect(local[0].args.some(arg => arg.includes(target)), target).toBe(true)
    }
    expect(auditChangedSpecExecution({ ...inputs, root: process.cwd(),
      collectFiles: (_root, cmd) => cmd.job === 'unit-mac/unit' ? [spec] : [],
    }).gaps).toEqual([spec])
    expect(auditChangedSpecExecution({ ...inputs, root: process.cwd(),
      collectFiles: (_root, cmd) => cmd.job === 'unit' ? [spec] : [],
    }).gaps).toEqual([])
  })
  it('rejects dynamic arguments in the macOS unit command', () => {
    const entry = structuredClone(entries[0])
    const use = entry.workflow.jobs['unit-mac'].uses
    const step = entry.reusableWorkflows![use].workflow.jobs.unit.steps.at(-1)
    step.run += ' --project="$OTHER_PROJECT"'
    expect(() => collectAutomaticRunnerCommands({ workflows: [entry], changedPaths: ['tests/integration/new.test.ts'],
      packageScripts: {}, unitRoute: 'unit-mac',
    })).toThrow('dynamic runner arguments')
  })
  it.each(['constant-false', 'missing-step', 'wrong-event', 'wrong-checkout', 'wrong-output', 'workflow-bash-env', 'job-bash-env', 'job-container', 'workflow-path', 'workflow-loader', 'job-services', 'job-defaults', 'workflow-defaults'])('rejects %s classifiers in both coverage and canonical', mutation => {
    const entry = structuredClone(entries[0])
    const steps = entry.workflow.jobs.changes.steps
    if (mutation === 'constant-false') steps[1].run = "echo 'tests=false' >> \"$GITHUB_OUTPUT\""
    if (mutation === 'missing-step') steps.pop()
    if (mutation === 'wrong-event') steps[1].env.EVENT_NAME = 'workflow_dispatch'
    if (mutation === 'wrong-checkout') steps[0].with.ref = 'dev'
    if (mutation === 'wrong-output') entry.workflow.jobs.changes.outputs.tests = 'false'
    if (mutation === 'workflow-bash-env') entry.workflow.env.BASH_ENV = '/tmp/hook'
    if (mutation === 'job-bash-env') entry.workflow.jobs.changes.env = { BASH_ENV: '/tmp/hook' }
    if (mutation === 'job-container') entry.workflow.jobs.changes.container = 'attacker/image'
    if (mutation === 'workflow-path') entry.workflow.env.PATH = '/tmp/malicious'
    if (mutation === 'workflow-loader') entry.workflow.env.LD_PRELOAD = '/tmp/hook.so'
    if (mutation === 'job-services') entry.workflow.jobs.changes.services = { hook: { image: 'attacker/image' } }
    if (mutation === 'job-defaults') entry.workflow.jobs.changes.defaults = { run: { shell: 'sh' } }
    if (mutation === 'workflow-defaults') entry.workflow.defaults = { run: { shell: 'sh' } }
    expect(() => collectAutomaticRunnerCommands({ workflows: [entry], changedPaths: ['tests/e2e/ci/new.spec.ts'], packageScripts: {} })).toThrow('condition prevents')
    expect(() => deriveCheckProfiles([{ id: 'pr', type: 'pull_request', action: 'synchronize', baseRef: 'dev', inventoryRef: 'bad', changedPaths: ['tests/e2e/ci/new.spec.ts'], workflows: [{ path: entry.path, source: YAML.stringify(entry.workflow), reusableWorkflows }] }])).toThrow('verified documentation classifier')
  })
  it.each(['literal-false', 'missing-needs'])('rejects %s session input bindings in both inventories', mutation => {
    const entry = structuredClone(entries[0])
    if (mutation === 'literal-false') entry.workflow.jobs['session-db'].with['tests-required'] = 'false'
    else entry.workflow.jobs['session-db'].needs = []
    expect(() => collectAutomaticRunnerCommands({ workflows: [entry], changedPaths: ['tests/integration/new.test.ts'], packageScripts: {} })).toThrow()
    expect(() => deriveCheckProfiles([{
      id: 'pr', type: 'pull_request', action: 'synchronize', baseRef: 'dev', inventoryRef: 'bad',
      changedPaths: ['tests/integration/new.test.ts'],
      workflows: [{ path: entry.path, source: YAML.stringify(entry.workflow), reusableWorkflows }],
    }])).toThrow()
  })
  it.each(['shallow-checkout', 'sparse-checkout', 'pinned-ref', 'reordered', 'constant-classifier', 'job-bash-env', 'job-container',
    'job-services', 'job-defaults', 'job-condition', 'other-output', 'other-step'])('rejects a unit shard whose self-classification is %s', mutation => {
    const entry = structuredClone(entries[0])
    const unit = entry.workflow.jobs.unit
    delete unit.if
    delete unit.needs
    unit.steps = [
      { uses: 'actions/checkout@v4', with: { 'fetch-depth': 2 } },
      structuredClone(entry.workflow.jobs.changes.steps[1]),
      ...unit.steps.slice(1).map((step: object) => ({ ...step, if: "steps.classify.outputs.tests == 'true'" })),
    ]
    const steps = unit.steps
    if (mutation === 'shallow-checkout') steps[0] = { uses: 'actions/checkout@v4' }
    if (mutation === 'sparse-checkout') steps[0] = { ...steps[0], with: { ...steps[0].with, 'sparse-checkout': '.github' } }
    if (mutation === 'pinned-ref') steps[0] = { ...steps[0], with: { ...steps[0].with, ref: 'dev' } }
    if (mutation === 'reordered') steps.splice(0, 2, steps[1], steps[0])
    if (mutation === 'constant-classifier') steps[1] = { ...steps[1], run: "echo 'tests=false' >> \"$GITHUB_OUTPUT\"" }
    if (mutation === 'job-bash-env') unit.env = { ...unit.env, BASH_ENV: '/tmp/hook' }
    if (mutation === 'job-container') unit.container = 'attacker/image'
    if (mutation === 'job-services') unit.services = { hook: { image: 'attacker/image' } }
    if (mutation === 'job-defaults') unit.defaults = { run: { shell: 'sh' } }
    if (mutation === 'job-condition') unit.if = "github.event_name == 'pull_request'"
    if (mutation === 'other-output') steps.at(-1).if = "steps.classify.outputs.android == 'true'"
    if (mutation === 'other-step') steps.at(-1).if = "steps.setup.outputs.tests == 'true'"
    expect(() => collectAutomaticRunnerCommands({ workflows: [entry], changedPaths: ['apps/desktop/src/App.tsx'], packageScripts: {} }))
      .toThrow('condition prevents')
  })
  it('rejects arbitrary guards and missing classifier dependency rather than exempting tests', () => {
    const entry = structuredClone(entries[0])
    for (const condition of ["needs.changes.outputs.android == 'true'", 'false', "github.event_name == 'pull_request'"]) {
      entry.workflow.jobs.unit.if = condition
      expect(() => collectAutomaticRunnerCommands({ workflows: [entry], changedPaths: ['tests/integration/next.test.ts'], packageScripts: {} })).toThrow('condition prevents')
    }
    delete entry.workflow.jobs.unit.if
    entry.workflow.jobs['session-db'].needs = []
    expect(() => collectAutomaticRunnerCommands({ workflows: [entry], changedPaths: ['tests/integration/next.test.ts'], packageScripts: {} })).toThrow('condition prevents')
  })
})
