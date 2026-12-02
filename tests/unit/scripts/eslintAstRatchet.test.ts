import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

const repo = resolve(__dirname, '../../..')
const scripts = 'scripts/checks'
const baseline = `${scripts}/eslint-ast-baseline.json`
const testFile = 'apps/desktop/src/example.test.ts'
const rendererFile = 'apps/desktop/src/example.ts'
const branches = (count: number) => `function constrained() { ${'if (true) {};'.repeat(count)} }`

let root: string

function write(path: string, code: string): void {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, code)
}

function lint(mode = 'check', baseRef = '') {
  const result = spawnSync(process.execPath, [
    join(root, scripts, 'eslint-ratchet.mjs'), mode, '.', '--ext', '.ts',
    '--cache', '--cache-strategy', 'content', '--cache-location', join(root, 'node_modules-cache') + '/',
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, GUGU_ESLINT_BASE_REF: baseRef } })
  return { status: result.status, output: result.stdout + result.stderr }
}

const movedFile = 'apps/desktop/src/新 入口.test.ts'
const renameBody = `export type Existing = any\n${Array.from({ length: 12 }, (_, i) => `export const stable${i} = ${i}`).join('\n')}`
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })

function commitBaseline() {
  write(testFile, renameBody)
  expect(lint('init').status).toBe(0)
  git('init', '-q')
  git('add', testFile, baseline)
  git('-c', 'user.name=Ratchet Fixture', '-c', 'user.email=ratchet@example.invalid', 'commit', '-qm', 'Record original debt')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'eslint-ast-ratchet-'))
  mkdirSync(join(root, scripts), { recursive: true })
  for (const file of ['eslint-ratchet.mjs', 'eslint-ast-rules.mjs', 'count-baseline.mts']) {
    copyFileSync(join(repo, scripts, file), join(root, scripts, file))
  }
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'junction')
  write('.eslintrc.cjs', "module.exports = { root: true, parser: '@typescript-eslint/parser', parserOptions: { sourceType: 'module' } }")
})

afterEach(() => rmSync(root, { force: true, recursive: true }))

describe('ESLint syntax ratchets', () => {
  test('counts the approved classes once per file and reuses cached debt', () => {
    const parses = join(root, 'parser-invocations')
    write('parser.cjs', `
      exports.parseForESLint = (...args) => {
        require('node:fs').appendFileSync(${JSON.stringify(parses)}, '.')
        return require('@typescript-eslint/parser').parseForESLint(...args)
      }
    `)
    write('.eslintrc.cjs', "module.exports = { root: true, parser: './parser.cjs', parserOptions: { sourceType: 'module' } }")
    write(testFile, `
      type Explicit = any
      const values = [undefined as any, <any>undefined]
      const literal = '/tmp'
      const template = \`/tmp/run-\${42}\`
      const other = '/tmpish'
      const separatelyGenerated = \`prefix-\${42}/tmp/run\`
      const main = require('../electron/legacy')
      ${branches(19)}
    `)
    write(rendererFile, `
      import type { Main } from '@main/legacy'
      import { type Other } from '../electron/other'
      export type { Exported } from '@main/legacy'
      const fixture = '/tmp/documented-product-example'
      ${branches(18)}
    `)
    expect(lint('init')).toMatchObject({ status: 0 })
    expect(JSON.parse(readFileSync(join(root, baseline), 'utf8'))).toEqual([
      { rule: 'cast-any', file: testFile, count: 2 },
      { rule: 'complexity', file: testFile, count: 1 },
      { rule: 'explicit-any', file: testFile, count: 1 },
      { rule: 'renderer-main-import', file: testFile, count: 1 },
      { rule: 'test-tmp-path', file: testFile, count: 2 },
    ])
    expect(readFileSync(parses, 'utf8')).toBe('..')
    expect(lint()).toEqual({ status: 0, output: '' })
    expect(readFileSync(parses, 'utf8')).toBe('..')
  }, 20_000)

  test('warns when a count decreases and lets prune record the reduction', () => {
    write(testFile, 'type First = any; type Second = any')
    expect(lint('init').status).toBe(0)
    write(testFile, 'type First = any')

    const stale = lint()
    expect(stale.status).toBe(0)
    expect(stale.output).toContain(`Warning: ${testFile}: explicit-any 2 -> 1; run node scripts/checks/eslint-cached.mts prune`)
    expect(JSON.parse(readFileSync(join(root, baseline), 'utf8'))).toEqual([
      { rule: 'explicit-any', file: testFile, count: 2 },
    ])
    expect(lint('prune').status).toBe(0)
    expect(JSON.parse(readFileSync(join(root, baseline), 'utf8'))).toEqual([
      { rule: 'explicit-any', file: testFile, count: 1 },
    ])
    expect(lint()).toEqual({ status: 0, output: '' })
  }, 20_000)

  test('accepts an unchanged count silently', () => {
    write(testFile, 'type First = any')
    expect(lint('init').status).toBe(0)
    write(testFile, 'type Renamed = any')
    expect(lint()).toEqual({ status: 0, output: '' })
  })

  test('rejects an increased count even with an inline disable', () => {
    write(testFile, 'type First = any')
    expect(lint('init').status).toBe(0)
    write(testFile, `
      type First = any
      // eslint-disable-next-line gugu-ast/syntax
      type Added = any
    `)
    for (const mode of ['check', 'prune']) {
      const added = lint(mode)
      expect(added.status).toBe(1)
      expect(added.output).toContain(`${testFile}: explicit-any 1 -> 2`)
    }
  }, 20_000)

  test('carries debt across a Git rename and prunes it to the new path', () => {
    commitBaseline()
    git('mv', testFile, movedFile)
    expect(lint('check', 'HEAD')).toEqual({ status: 0, output: '' })
    expect(lint('prune', 'HEAD').status).toBe(0)
    expect(JSON.parse(readFileSync(join(root, baseline), 'utf8'))).toEqual([
      { rule: 'explicit-any', file: movedFile, count: 1 },
    ])
    expect(lint('check', 'HEAD')).toEqual({ status: 0, output: '' })
  }, 20_000)

  test('rejects debt in a copied file when the original remains', () => {
    commitBaseline()
    write(movedFile, renameBody)
    git('add', movedFile)
    const result = lint('check', 'HEAD')
    expect(result.status).toBe(1)
    expect(result.output).toContain(`${movedFile}: explicit-any 0 -> 1`)
  }, 20_000)

  test('rejects a new rule hit in a renamed file', () => {
    commitBaseline()
    git('mv', testFile, movedFile)
    write(movedFile, `${renameBody}\nexport const added = undefined as any`)
    const result = lint('check', 'HEAD')
    expect(result.status).toBe(1)
    expect(result.output).toContain(`${movedFile}: cast-any 0 -> 1`)
  }, 20_000)

  test('rejects increased debt after a rename even if the candidate baseline is edited', () => {
    commitBaseline()
    git('mv', testFile, movedFile)
    write(movedFile, `${renameBody}\nexport type Added = any`)
    const increased = lint('check', 'HEAD')
    expect(increased.status).toBe(1)
    expect(increased.output).toContain(`${movedFile}: explicit-any 1 -> 2`)

    write(baseline, JSON.stringify([{ rule: 'explicit-any', file: movedFile, count: 2 }]))
    const raised = lint('check', 'HEAD')
    expect(raised.status).toBe(2)
    expect(raised.output).toContain('The baseline can only shrink')
    expect(raised.output).toContain(`${movedFile}: explicit-any 1 -> 2`)
  }, 20_000)

  test('blocks renderer value imports and feed config directly', () => {
    write(rendererFile, 'export {}')
    expect(lint('init')).toMatchObject({ status: 0 })
    write(rendererFile, `
      import { value } from '@main/legacy'
      export { value as renamed } from '@root/main/legacy'
      const runtime = import(\`../electron/main\`)
      const cjs = require('../electron/entry')
      import bridge = require('../electron/main')
      import feeds from '../electron/updateFeeds.json?raw'
    `)
    const result = lint()
    expect(result.status).toBe(1)
    expect(result.output.match(/renderer-main-import/g)).toHaveLength(5)
    expect(result.output).toContain('renderer-feed-config')
  })
})
