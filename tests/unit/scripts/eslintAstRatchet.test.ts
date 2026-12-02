import { spawnSync } from 'node:child_process'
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

function lint(mode = 'check') {
  const result = spawnSync(process.execPath, [
    join(root, scripts, 'eslint-ratchet.mjs'), mode, '.', '--ext', '.ts',
    '--cache', '--cache-strategy', 'content', '--cache-location', join(root, 'node_modules-cache') + '/',
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, GUGU_ESLINT_BASE_REF: '' } })
  return { status: result.status, output: result.stdout + result.stderr }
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
    expect(lint()).toMatchObject({ status: 0 })
    expect(lint()).toMatchObject({ status: 0 })
    write(testFile, 'type Remaining = any')
    const stale = lint()
    expect(stale.status).toBe(1)
    expect(stale.output).toContain(`${testFile}: cast-any 2 -> 0`)
    expect(lint('prune')).toMatchObject({ status: 0 })
    expect(lint()).toMatchObject({ status: 0 })
    write(testFile, `
      type Remaining = any
      // eslint-disable-next-line gugu-ast/syntax
      type Added = any
    `)
    const added = lint('prune')
    expect(added.status).toBe(1)
    expect(added.output).toContain(`${testFile}: explicit-any 1 -> 2`)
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
