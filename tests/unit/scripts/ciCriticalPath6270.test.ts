import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { cacheBucket, eslintArgs } from '../../../scripts/checks/eslint-cached.mts'
import {
  nativeRebuildNeeded,
  packageJsonNativeFieldsChanged,
  pathNeedsNativeRebuild,
} from '../../../scripts/ci/native-rebuild-needed.mts'

const repoRoot = path.resolve(__dirname, '../../..')
const scripts = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).scripts as Record<
  string,
  string
>

// @@@6270 PR CI 的构建变体只许比发布用的那条**少**两段,❌ 不许悄悄多出或少掉别的:
// 少掉的 tsgo 由 policy 的 `pnpm typecheck` 跑(同一份根 tsconfig,tsgo 不读 GUGU_TARGET),
// 少掉的 rebuild:native 由各个构建 job 自己跑。其余每一段都必须一字不差。
describe('PR CI 构建变体与发布构建同源(#6270)', () => {
  test('build:app:ci = build:app 去掉 tsgo 与 rebuild:native', () => {
    const full = scripts['build:app'].split(' && ')
    expect(full).toContain('tsgo --noEmit')
    expect(full).toContain('pnpm rebuild:native')
    const expected = full.filter((step) => step !== 'tsgo --noEmit' && step !== 'pnpm rebuild:native')
    expect(scripts['build:app:ci'].split(' && ')).toEqual(expected)
  })

  test('build:renderer:ci = build:renderer 去掉 tsgo', () => {
    const full = scripts['build:renderer'].split(' && ')
    expect(full).toContain('GUGU_TARGET=web tsgo --noEmit')
    expect(scripts['build:renderer:ci'].split(' && ')).toEqual(
      full.filter((step) => step !== 'GUGU_TARGET=web tsgo --noEmit'),
    )
  })

  test('typecheck 跑的正是构建里被去掉的那条 tsgo', () => {
    expect(scripts.typecheck.split(' && ')).toContain('tsgo --noEmit')
  })
})

describe('eslint 缓存(#6270)', () => {
  test('缓存键里补上 lockfile:lockfile 不同 ⇒ 桶不同', () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-bucket-'))
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'eslint-bucket-'))
    try {
      fs.writeFileSync(path.join(a, 'pnpm-lock.yaml'), 'eslint@8.57.1\n')
      fs.writeFileSync(path.join(b, 'pnpm-lock.yaml'), 'eslint@8.57.2\n')
      expect(cacheBucket(a)).not.toBe(cacheBucket(b))
      expect(cacheBucket(a)).toBe(cacheBucket(a))
    } finally {
      fs.rmSync(a, { recursive: true, force: true })
      fs.rmSync(b, { recursive: true, force: true })
    }
  })

  test('必须是 content 策略(CI checkout 会刷新 mtime),目录以 / 结尾', () => {
    const args = eslintArgs(['.'], { bucketDir: '/x/bucket', noCache: false })
    expect(args).toEqual(['.', '--cache', '--cache-strategy', 'content', '--cache-location', '/x/bucket/'])
    expect(eslintArgs(['.'], { bucketDir: '/x', noCache: true })).toEqual(['.'])
  })

  test('lint 的 eslint 段参数与改动前一致', () => {
    expect(scripts['lint:eslint']).toContain(
      '. --ext .ts,.tsx,.js,.cjs,.mjs,.mts --report-unused-disable-directives --max-warnings 0',
    )
  })
})

describe('原生重编的触发判据(#6270)', () => {
  test.each([
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'patches/node-pty@1.1.0.patch',
    'scripts/build/rebuild-native.cjs',
    'scripts/build/verify-dev-native-probe.cjs',
    'scripts/build/native-addon-build-policy.cjs',
    '.node-version',
  ])('%s 变了要重编', (file) => {
    expect(pathNeedsNativeRebuild(file)).toBe(true)
  })

  test.each(['apps/desktop/src/App.tsx', 'scripts/build-provenance.mjs', 'README.md'])('%s 变了不必重编', (file) => {
    expect(pathNeedsNativeRebuild(file)).toBe(false)
  })

  test('package.json 只改 scripts 不触发,改依赖触发', () => {
    const base = JSON.stringify({ scripts: { a: '1' }, devDependencies: { electron: '44.0.0' } })
    expect(packageJsonNativeFieldsChanged(base, JSON.stringify({ scripts: { a: '2' }, devDependencies: { electron: '44.0.0' } }))).toBe(false)
    expect(packageJsonNativeFieldsChanged(base, JSON.stringify({ scripts: { a: '1' }, devDependencies: { electron: '45.0.0' } }))).toBe(true)
    expect(packageJsonNativeFieldsChanged(base, '{ broken')).toBe(true)
  })

  test('拿不到两份 package.json 时一改就算需要(宁多编一次)', () => {
    expect(nativeRebuildNeeded(['package.json']).needed).toBe(true)
    expect(nativeRebuildNeeded(['apps/desktop/src/App.tsx']).needed).toBe(false)
  })
})
