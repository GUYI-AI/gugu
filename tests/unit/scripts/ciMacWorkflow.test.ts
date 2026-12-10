import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { deriveCheckProfiles } from '../../../scripts/ci/check-verdict.mts'
import { CONTRACT_RUN_PATTERNS, DB_RUN_PATTERNS, FULL_RUN_PATTERNS, contractRunDue, dbRunDue, fullRunDue } from '../../../scripts/ci/docs-filter-contract.mts'

const ci = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
const devLinuxSource = readFileSync('.github/workflows/ci-dev-linux.yml', 'utf8')
const devLinux = YAML.parse(devLinuxSource)
const classifyScript = ci.jobs.changes.steps.find((step: { id?: string }) => step.id === 'classify').run

function classifyRun(files: string[], env: Record<string, string> = {}, contents: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-mac-classify-'))
  try {
    const output = path.join(root, 'outputs')
    const summary = path.join(root, 'summary')
    const requests = path.join(root, 'requests')
    writeFileSync(requests, '')
    // Supply the diff at the shell boundary; never consult the real checkout or a network remote.
    // `git show HEAD:<file>` answers from CLASSIFIER_CONTENT (`file<TAB>content` lines); everything else is refused.
    const diff = 'git() { case "$*" in "diff --name-only HEAD^1 HEAD") printf "%s\\n" "$CLASSIFIER_FILES" ;; '
      + '"show HEAD:"*) awk -F "\\t" -v f="${2#HEAD:}" \'$1 == f { print $2 }\' <<< "$CLASSIFIER_CONTENT" ;; *) return 98 ;; esac; }\n'
    const api = String.raw`gh() {
      printf '%s\n' "$3" >> "$CLASSIFIER_API_LOG"
      case "$3" in
        */workflows/ci.yml/runs\?*status=queued*) result=$CLASSIFIER_MAC_QUEUED_RUNS ;;
        */workflows/ci.yml/runs\?*) result=$CLASSIFIER_MAC_RUNS ;;
        */runs/*/jobs\?*) result=$(awk -F '\t' -v route="$3" '$1 == route { print $2 }' <<< "$CLASSIFIER_MAC_JOBS") ;;
        *) return 98 ;;
      esac
      [ "$result" != error ] || return 1
      printf '%s\n' "$result"
    }
    `
    execFileSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', diff + api + classifyScript], {
      cwd: root,
      env: {
        PATH: `${root}:/usr/bin:/bin`,
        HOME: process.env.HOME,
        BASH_ENV: '/dev/null',
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_RUN_ID: '100',
        CLASSIFIER_FILES: files.join('\n'),
        CLASSIFIER_CONTENT: Object.entries(contents).map(([file, content]) => `${file}\t${content}`).join('\n'),
        CLASSIFIER_API_LOG: requests,
        CLASSIFIER_MAC_QUEUED_RUNS: '',
        CLASSIFIER_MAC_RUNS: '',
        CLASSIFIER_MAC_JOBS: '',
        EVENT_NAME: 'pull_request',
        GITHUB_REPOSITORY: 'GUYI-AI/gugu',
        PR_HEAD_REPOSITORY: 'GUYI-AI/gugu',
        PR_HEAD_REF: 'fix/example',
        PR_BASE_REF: 'dev',
        ...env,
      },
    })
    return {
      outputs: Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('='))),
      summary: readFileSync(summary, 'utf8').trim(),
      requests: readFileSync(requests, 'utf8').trim().split('\n').filter(Boolean),
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function classifyOutputs(...args: Parameters<typeof classifyRun>) {
  return classifyRun(...args).outputs
}

function classify(files: string[], env?: Record<string, string>, contents?: Record<string, string>) {
  const outputs = classifyOutputs(files, env, contents)
  delete outputs['unit-hosted']
  delete outputs['unit-mac']
  delete outputs.browser
  return outputs
}

const noBuilds = { build: 'false', 'desktop-mac': 'false', 'desktop-linux': 'false', android: 'false', native: 'false' }
const allBuilds = { build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'true' }

describe('PR macOS path classification', () => {
  it('selects one unit runner for each PR or manual run', () => {
    const source = ['apps/desktop/src/App.tsx']
    for (const [files, env, hosted, mac] of [
      [source, {}, 'false', 'true'],
      [['pnpm-lock.yaml'], {}, 'false', 'true'],
      [source, { PR_HEAD_REPOSITORY: 'fork/gugu' }, 'true', 'false'],
      [source, { PR_BASE_REF: 'fixture' }, 'true', 'false'],
      [[], { EVENT_NAME: 'workflow_dispatch' }, 'true', 'false'],
      [['README.md'], {}, 'false', 'false'],
    ] as const) {
      const outputs = classifyOutputs([...files], env)
      expect(outputs).toMatchObject({ 'unit-hosted': hosted, 'unit-mac': mac })
      // Source checks always run on the hosted job, so the classifier no longer routes them.
      expect(outputs).not.toHaveProperty('policy-mac')
    }
  })

  const poolTestFile = ['apps/desktop/src/App.tsx']
  const mac = { 'unit-hosted': 'false', 'unit-mac': 'true' }
  const hosted = { 'unit-hosted': 'true', 'unit-mac': 'false' }
  const api = 'repos/GUYI-AI/gugu/actions'
  const listRuns = (status: string) => `${api}/workflows/ci.yml/runs?event=pull_request&status=${status}&per_page=100`
  const listJobs = (run: number) => `${api}/runs/${run}/jobs?per_page=100`

  it('counts one active PR across jobs and attempts, skipping the current run', () => {
    const result = classifyRun(poolTestFile, {
      CLASSIFIER_MAC_RUNS: '100\t11\n101\t12\n102\t12\n103\t13',
      CLASSIFIER_MAC_JOBS: `${listJobs(101)}\t0\n${listJobs(101)}\t60\n${listJobs(102)}\t20`,
    })
    expect(result.outputs).toMatchObject(mac)
    expect(result.summary).toContain('Active mac1 PRs: 1. Longest mac1 wait (seconds): 60.')
    expect(result.requests).toEqual([listRuns('queued'), listRuns('in_progress'), listJobs(101), listJobs(102), listJobs(103)])
  })

  it('counts PRs whose runs report queued while only their Mac jobs wait', () => {
    const result = classifyRun(poolTestFile, {
      CLASSIFIER_MAC_QUEUED_RUNS: '101\t12',
      CLASSIFIER_MAC_JOBS: `${listJobs(101)}\t61`,
    })
    expect(result.outputs).toMatchObject(hosted)
    expect(result.summary).toContain('Active mac1 PRs: 1. Longest mac1 wait (seconds): 61.')
  })

  it('reserves capacity for two already routed PRs before their Mac jobs appear', () => {
    const result = classifyRun(poolTestFile, {
      CLASSIFIER_MAC_RUNS: '101\t12\n102\t13',
      // Each hosted Route contributes one busy record with zero time waiting for mac1.
      CLASSIFIER_MAC_JOBS: `${listJobs(101)}\t0\n${listJobs(102)}\t0`,
    })
    expect(result.outputs).toMatchObject(hosted)
    expect(result.summary).toContain('Active mac1 PRs: 2. Longest mac1 wait (seconds): 0.')
  })

  it.each([
    ['101\t12\n102\t13', [['101', '0'], ['102', '40']], 'At least 2 PRs', 2, 40],
    ['101\t12', [['101', '61']], 'queued for more than 60 seconds', 1, 61],
  ] as const)('overflows when the pool is full or a job is stuck in its queue', (runs, jobs, reason, count, seconds) => {
    const result = classifyRun(poolTestFile, {
      CLASSIFIER_MAC_RUNS: runs,
      CLASSIFIER_MAC_JOBS: jobs.map(([run, age]) => `${listJobs(Number(run))}\t${age}`).join('\n'),
    })
    expect(result.outputs).toMatchObject(hosted)
    expect(result.summary).toContain(reason)
    expect(result.summary).toContain(`Active mac1 PRs: ${count}. Longest mac1 wait (seconds): ${seconds}.`)
  })

  it.each([
    ['error', ''],
    ['101\t12', `${listJobs(101)}\terror`],
  ])('keeps both checks hosted when a pool query fails', (runs, jobs) => {
    const result = classifyRun(poolTestFile, { CLASSIFIER_MAC_RUNS: runs, CLASSIFIER_MAC_JOBS: jobs })
    expect(result.outputs).toMatchObject(hosted)
    expect(result.summary).toContain('Could not read mac1 pool load')
    expect(result.summary).toContain('Active mac1 PRs: unavailable. Longest mac1 wait (seconds): unavailable.')
  })

  it('never queries the mac1 pool for a fork', () => {
    const result = classifyRun(poolTestFile, { PR_HEAD_REPOSITORY: 'fork/gugu' })
    expect(result.outputs).toMatchObject(hosted)
    expect(result.requests).toEqual([])
    expect(result.summary).toContain('Active mac1 PRs: not checked.')
  })

  it.each([
    '.github/workflows/ci.yml', '.github/actions/setup-community/action.yml',
    '.node-version', '.npmrc', 'package.json', 'packages/core/package.json',
    'apps/desktop/package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'patches/native.patch',
  ])('%s requires every platform build and every test job', file => {
    expect(classify([file])).toEqual({ ...allBuilds, tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'false' })
  })

  it.each([
    ['apps/desktop/session-tooling/node-deps/package-lock.json', 'false'],
    ['apps/desktop/native/mac-helper/Sources/GuguMacHelper/main.swift', 'true'],
    ['apps/desktop/native/mac-window-controls/window-controls.mm', 'true'],
    ['apps/desktop/native/projection-media/encoder.go', 'false'], ['apps/desktop/native/projection-media/node/host.mjs', 'false'],
    ['scripts/build/build-mac-native.mjs', 'true'],
    ['scripts/build/build-mac-window-controls.mjs', 'true'],
  ])('%s is a full run that requires Mac without adding Android (native helpers compiled: %s)', (file, native) => {
    expect(classify([file]))
      .toEqual({ build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'false', tests: 'true', full: 'true', db: 'true', contract: 'true', native })
  })

  it.each([
    'scripts/ci/check-verdict.mts', 'scripts/test-infra/vitest-browser-shards.mjs', 'scripts/checks/example.mjs',
    'scripts/build-provenance.mjs', 'tests/unit/scripts/ciMacWorkflow.test.ts', '.github/workflows/ci-dev-linux.yml',
    'vitest.config.ts', 'playwright.config.mts', 'tests/e2e/ci/local/next.spec.ts',
  ])('%s is a full run that still builds Linux/web without requiring PR Mac', file => {
    expect(classify([file])).toEqual({ build: 'true', 'desktop-mac': 'false', 'desktop-linux': 'true', android: 'false', tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'false' })
  })

  it.each(['scripts/build/android-gradle-build.sh', 'scripts/build/phone-web-dir.mts'])(
    '%s is a full run that preserves Android without requiring Mac', file => {
      expect(classify([file])).toEqual({ build: 'true', 'desktop-mac': 'false', 'desktop-linux': 'false', android: 'true', tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'false' })
    },
  )

  it.each([
    'apps/desktop/src/App.tsx', 'apps/desktop/nativeBridge.ts', 'vite.config.mts', 'electron-builder.cjs',
    'build-resources/icon.icns', 'apps/mobile/src/main.ts', 'capacitor.config.ts', 'tests/unit/desktop/example.test.ts',
  ])('%s runs the unit shards and builds nothing on a pull request', file => {
    expect(classify([file])).toEqual({ ...noBuilds, tests: 'true', full: 'false', db: 'false', contract: 'false' })
  })

  it('keeps the per-file build rules on a full run', () => {
    expect(classify(['apps/mobile/src/main.ts', 'scripts/ci/check-verdict.mts']))
      .toEqual({ build: 'true', 'desktop-mac': 'false', 'desktop-linux': 'true', android: 'true', tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'false' })
    expect(classify(['apps/desktop/native/projection-media/flv.go', 'tests/e2e/ci/local/next.spec.ts']))
      .toEqual({ build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'false', tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'false' })
    expect(classify(['apps/desktop/native/projection-media/flv.go', 'apps/desktop/native/mac-helper/Package.swift']))
      .toEqual({ build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'false', tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'true' })
  })

  it('preserves documentation skips and combines mixed file lists', () => {
    expect(classify(['README.md', 'docs/guide.txt', '.github/actions/README.md']))
      .toEqual({ ...noBuilds, tests: 'false', full: 'false', db: 'false', contract: 'false' })
    // The App interface reference ships in the client: its tests run.
    expect(classify(['docs/guides/apps/apps-agents.md']))
      .toEqual({ ...noBuilds, tests: 'true', full: 'false', db: 'false', contract: 'false' })
    expect(classify(['apps/desktop/src/App.tsx', 'apps/mobile/src/main.ts', '.github/README.md', 'apps/desktop/native/README.md']))
      .toEqual({ ...noBuilds, tests: 'true', full: 'false', db: 'false', contract: 'false' })
    expect(classify(['apps/desktop/src/App.tsx', 'apps/desktop/native/projection-media/flv.go', 'apps/mobile/src/main.ts']))
      .toEqual({ ...allBuilds, tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'false' })
  })

  it('agrees with fullRunDue, which the spec-coverage checker uses, on every path', () => {
    for (const file of [
      ...FULL_RUN_PATTERNS.map(pattern => pattern.replaceAll('*', 'a/b')), 'README.md', 'docs/package.json',
      '.github/README.md', 'apps/desktop/src/App.tsx', 'apps/vitest.config.ts', 'apps/scripts/example.mjs',
      'tests/integration/next.test.ts', 'tests/unit/desktop/example.test.ts', 'xpackage.json',
    ]) {
      expect(classify([file]).full, file).toBe(String(fullRunDue([file])))
    }
  })

  it('enables browser jobs only for manual CI, even when a PR requests the full checks', () => {
    expect(classifyOutputs(['.github/workflows/ci.yml'])).toMatchObject({ full: 'true', db: 'true', contract: 'true', browser: 'false' })
    expect(classifyOutputs(['README.md'], { PR_HEAD_REF: 'integration/beta-20261103' }))
      .toMatchObject({ full: 'true', db: 'true', contract: 'true', browser: 'false' })
    expect(classifyOutputs([], { EVENT_NAME: 'workflow_dispatch' })).toMatchObject({ full: 'true', db: 'true', contract: 'true', browser: 'true' })
  })

  it('agrees with dbRunDue and contractRunDue, which the spec-coverage checker uses, on every path', () => {
    for (const file of [
      ...DB_RUN_PATTERNS.map(pattern => pattern.replaceAll('*', 'a/b')),
      ...CONTRACT_RUN_PATTERNS.map(pattern => pattern.replaceAll('*', 'a/b')),
      'apps/desktop/src/App.tsx', 'apps/desktop/src/App.css', 'packages/core/package.json', 'README.md', 'docs/x.db.test.ts',
    ]) {
      const outputs = classify([file])
      expect(outputs.db, file).toBe(String(dbRunDue([file])))
      expect(outputs.contract, file).toBe(String(contractRunDue([file])))
    }
  })

  it('turns db on for a file importing the main database and contract on for a call into the community backend', () => {
    const plain = 'apps/desktop/electron/session/main/core/example.ts'
    expect(classify([plain], {}, { [plain]: "import { db } from '@main/db/client'" }))
      .toMatchObject({ db: 'true', contract: 'false', full: 'false' })
    for (const call of ["supabase.rpc('get_chat', {})", 'client.schema("chat").from("messages").select()', 'sb.from(`chats`)']) {
      expect(classify([plain], {}, { [plain]: call }), call).toMatchObject({ db: 'false', contract: 'true' })
    }
    // Array.from and a drizzle table read are not backend calls.
    expect(classify([plain], {}, { [plain]: 'Array.from(rows); db.select().from(sessions)' }))
      .toMatchObject({ db: 'false', contract: 'false' })
  })

  // gugu-dev#2035 acceptance, as recorded on the PR: the path part of the two PRs whose database and contract jobs
  // were skipped, and a CSS-only change. (The full replay against the real merge commits is in the PR description.)
  it('replays gugu#4360 and gugu#4369 as due and a CSS-only change as not due', () => {
    expect(classify([
      'apps/desktop/electron/session/main/core/sessions/inbox-read-retry.db.test.ts',
      'packages/core/src/local/agent/groupRules.ts', 'tests/contract/supabase/systemMessageDelivery6016.test.ts',
    ])).toMatchObject({ db: 'true', contract: 'true', full: 'false' })
    expect(classify([
      'apps/desktop/electron/session/main/core/automations/actions/deliverToAgent.ts',
      'apps/desktop/electron/session/main/core/automations/agent-schedules.db.test.ts',
    ])).toMatchObject({ db: 'true', full: 'false' })
    expect(classify(['apps/desktop/src/components/PanelToggleIcon.css']))
      .toMatchObject({ db: 'false', contract: 'false', full: 'false' })
  })

  it('preserves the exact integration bypass and manual full build', () => {
    const full = { ...allBuilds, tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'true' }
    expect(classify(['README.md'], { PR_HEAD_REF: 'integration/beta-20261103' })).toEqual(full)
    expect(classify([], { EVENT_NAME: 'workflow_dispatch' })).toEqual(full)
    expect(classify(['README.md'], {
      PR_HEAD_REF: 'integration/beta-20261103', PR_HEAD_REPOSITORY: 'contributor/gugu',
    })).toEqual({ ...noBuilds, tests: 'false', full: 'false', db: 'false', contract: 'false' })
    expect(classify(['README.md'], { PR_HEAD_REF: 'Integration/beta-20261103' }))
      .toEqual({ ...noBuilds, tests: 'false', full: 'false', db: 'false', contract: 'false' })
  })
})

describe('dev verification workflow contracts', () => {
  it('keeps Linux manual-only (the cache seeder runs its shards on push), and never lets a newer run displace an older commit verdict', () => {
    expect(devLinux.on).toEqual({ workflow_dispatch: null })
    // Manual-only is safe because the dev cache seeder runs the very same unit shards on every dev push.
    const shardRun = (workflow: { jobs: Record<string, { steps: Array<{ run?: string }> }> }) =>
      Object.values(workflow.jobs).flatMap(seeded => seeded.steps.map(step => step.run)).find(run => run?.startsWith('pnpm exec vitest run --project gugu'))
    expect(shardRun(devLinux)).toContain('--shard=${{ matrix.shard }}/3')
    expect(shardRun(YAML.parse(readFileSync('.github/workflows/ci-cache.yml', 'utf8')))).toBe(shardRun(devLinux))
    expect(ci.on).not.toHaveProperty('push')
    expect(devLinux.concurrency).toBeUndefined()
    expect(Object.keys(devLinux.jobs)).toEqual(['linux-checks', 'typecheck'])
    expect((Object.values(devLinux.jobs) as Array<{ concurrency?: unknown }>).every((job) => job.concurrency === undefined))
      .toBe(true)
  })

  it('copies the same three Linux unit shards and runs typecheck once in its own job', () => {
    const original = ci.jobs.unit
    const linux = devLinux.jobs['linux-checks']
    expect(linux['runs-on']).toBe(original['runs-on'])
    expect(linux.strategy).toEqual(original.strategy)
    expect(linux.env).toEqual(original.env)
    expect(linux.steps).toEqual(original.steps)
    expect(linux.permissions).toEqual({ contents: 'read', actions: 'read' })
    const typecheck = devLinux.jobs.typecheck
    expect(typecheck['runs-on']).toBe('ubuntu-24.04')
    expect(typecheck.strategy).toBeUndefined()
    expect(typecheck.steps.filter((step: { run?: string }) => step.run).map((step: { run: string }) => step.run))
      .toEqual(['pnpm typecheck'])
    expect(ci.jobs.policy.steps.some((step: { run?: string }) => step.run === 'pnpm typecheck')).toBe(true)
    expect(typecheck.permissions).toEqual({ contents: 'read', actions: 'read' })
    expect(devLinux.env).toEqual(ci.env)
    expect(devLinux.permissions).toEqual({ contents: 'read', actions: 'read' })
  })

  it('canonical derives nothing on dev push and all seven checks on manual runs', () => {
    const workflows = [{ path: '.github/workflows/ci-dev-linux.yml', source: devLinuxSource }]
    const event = { id: 'push:dev', type: 'push', ref: 'refs/heads/dev', changedPaths: ['README.md'], inventoryRef: 'candidate', workflows }
    expect(deriveCheckProfiles([event])[0].checks).toEqual([])
    const manual = deriveCheckProfiles([{ ...event, id: 'manual', type: 'workflow_dispatch' }])
    expect(manual.flatMap(profile => profile.checks).sort()).toEqual([
      ...Array.from({ length: 3 }, (_, i) => `Dev Linux checks (${i + 1}/3)`),
      'Dev typecheck',
    ].sort())
    expect(deriveCheckProfiles([{ ...event, id: 'push:main', ref: 'refs/heads/main' }])[0].checks).toEqual([])
    expect(deriveCheckProfiles([{ ...event, id: 'pr', type: 'pull_request', ref: 'refs/pull/1/merge', baseRef: 'dev' }])[0].checks).toEqual([])
  })
})
