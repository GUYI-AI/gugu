import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { CONTRACT_RUN_PATTERNS, DB_RUN_PATTERNS, FULL_RUN_PATTERNS, contractRunDue, dbRunDue, fullRunDue } from '../../../scripts/ci/docs-filter-contract.mts'

const ci = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
const classifyScript = ci.jobs.changes.steps.find((step: { id?: string }) => step.id === 'classify').run

function classifyOutputs(files: string[], env: Record<string, string> = {}, contents: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'ci-mac-classify-'))
  try {
    const output = path.join(root, 'outputs')
    // Supply the diff at the shell boundary; never consult the real checkout or a network remote.
    // `git show HEAD:<file>` answers from CLASSIFIER_CONTENT (`file<TAB>content` lines); everything else is refused.
    const diff = 'git() { case "$*" in "diff --name-only HEAD^1 HEAD") printf "%s\\n" "$CLASSIFIER_FILES" ;; '
      + '"show HEAD:"*) awk -F "\\t" -v f="${2#HEAD:}" \'$1 == f { print $2 }\' <<< "$CLASSIFIER_CONTENT" ;; *) return 98 ;; esac; }\n'
    execFileSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', diff + classifyScript], {
      cwd: root,
      env: {
        PATH: `${root}:/usr/bin:/bin`,
        HOME: process.env.HOME,
        BASH_ENV: '/dev/null',
        GITHUB_OUTPUT: output,
        CLASSIFIER_FILES: files.join('\n'),
        CLASSIFIER_CONTENT: Object.entries(contents).map(([file, content]) => `${file}\t${content}`).join('\n'),
        EVENT_NAME: 'pull_request',
        GITHUB_REPOSITORY: 'GUYI-AI/gugu',
        PR_HEAD_REPOSITORY: 'GUYI-AI/gugu',
        PR_HEAD_REF: 'fix/example',
        PR_BASE_REF: 'dev',
        ...env,
      },
    })
    return Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map(line => line.split('=')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function classify(files: string[], env?: Record<string, string>, contents?: Record<string, string>) {
  const outputs = classifyOutputs(files, env, contents)
  delete outputs['unit-hosted']
  delete outputs['unit-mac']
  delete outputs.browser
  delete outputs.ios
  return outputs
}

const noBuilds = { build: 'false', 'desktop-mac': 'false', 'desktop-linux': 'false', android: 'false', native: 'false' }
const allBuilds = { build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'true' }

describe('PR macOS path classification', () => {
  it('runs the iOS tests when the iPhone App, its embedded runtime or their runner changes, on trusted PRs only', () => {
    for (const file of ['apps/mobile/ios/Host/GuguIOSBackendStore.swift', 'apps/mobile/runtime/phone-actions.mjs', 'scripts/test/ios.mts', 'scripts/build/build-ios-agent.mjs']) {
      expect(classifyOutputs([file]).ios).toBe('true')
    }
    expect(classifyOutputs(['apps/desktop/src/App.tsx', 'apps/mobile/android/app/build.gradle']).ios).toBe('false')
    expect(classifyOutputs(['apps/mobile/ios/Host/GuguIOSBackendStore.swift'], { PR_HEAD_REPOSITORY: 'fork/gugu' }).ios).toBe('false')
    expect(classifyOutputs([], { EVENT_NAME: 'workflow_dispatch' }).ios).toBe('false')
  })

  it('always runs due units on Ubuntu and adds Mac coverage only for trusted PRs', () => {
    const source = ['apps/desktop/src/App.tsx']
    for (const [files, env, hosted, mac] of [
      [source, {}, 'true', 'true'],
      [['pnpm-lock.yaml'], {}, 'true', 'true'],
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
    ['apps/desktop/native/linux-helper/helper.c', 'false'], ['apps/desktop/native/linux-helper/host.mjs', 'false'],
    ['scripts/build/build-mac-native.mjs', 'true'],
    ['scripts/build/build-mac-window-controls.mjs', 'true'],
  ])('%s is a full run that requires Mac without adding Android (native helpers compiled: %s)', (file, native) => {
    expect(classify([file]))
      .toEqual({ build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'false', tests: 'true', full: 'true', db: 'true', contract: 'true', native })
  })

  it.each([
    'scripts/ci/check-verdict.mts', 'scripts/test-infra/vitest-browser-shards.mjs', 'scripts/checks/example.mjs',
    'scripts/build-provenance.mjs', 'tests/unit/scripts/ciMacWorkflow.test.ts', '.github/workflows/ci-cache.yml',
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
    expect(classify(['apps/desktop/native/linux-helper/helper.c', 'tests/e2e/ci/local/next.spec.ts']))
      .toEqual({ build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'false', tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'false' })
    expect(classify(['apps/desktop/native/linux-helper/helper.c', 'apps/desktop/native/mac-helper/Package.swift']))
      .toEqual({ build: 'true', 'desktop-mac': 'true', 'desktop-linux': 'true', android: 'false', tests: 'true', full: 'true', db: 'true', contract: 'true', native: 'true' })
  })

  it('preserves documentation skips and combines mixed file lists', () => {
    expect(classify(['README.md', 'docs/guide.txt', '.github/actions/README.md']))
      .toEqual({ ...noBuilds, tests: 'false', full: 'false', db: 'false', contract: 'false' })
    // The App interface reference ships in the client: its tests run.
    expect(classify(['docs/guides/apps/agents/see.md']))
      .toEqual({ ...noBuilds, tests: 'true', full: 'false', db: 'false', contract: 'false' })
    expect(classify(['apps/desktop/src/App.tsx', 'apps/mobile/src/main.ts', '.github/README.md', 'apps/desktop/native/README.md']))
      .toEqual({ ...noBuilds, tests: 'true', full: 'false', db: 'false', contract: 'false' })
    expect(classify(['apps/desktop/src/App.tsx', 'apps/desktop/native/linux-helper/helper.c', 'apps/mobile/src/main.ts']))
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
