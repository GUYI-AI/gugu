import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { checkGraphLeaves, compare, entries, explain, facadeNames, main, report, type Cruise } from '../../../scripts/checks/arch-ratchet.mts'

const E = 'apps/desktop/electron'
const STATIC = ['local', 'import']
const LAZY = ['local', 'dynamic-import']
const TYPE = ['local', 'type-only', 'import']

/** A dependency-cruiser result from `file: [[target, kinds], ...]`. */
function cruise(graph: Record<string, [string, string[]][]>): Cruise {
  const files = new Set([...Object.keys(graph), ...Object.values(graph).flat().map(([to]) => to)])
  return {
    modules: [...files].map(source => ({
      source,
      dependencies: (graph[source] ?? []).map(([resolved, dependencyTypes]) => ({ resolved, dependencyTypes })),
    })),
    summary: { totalCruised: files.size },
  }
}

describe('layer rules', () => {
  test('root reaches session only through sessionpage', () => {
    expect(entries(cruise({
      [`${E}/main.ts`]: [[`${E}/session/host.ts`, STATIC], [`${E}/sessionpage/adapter.ts`, STATIC]],
      [`${E}/sessionpage/adapter.ts`]: [[`${E}/session/host.ts`, STATIC]],
    }))).toEqual([`layer root-goes-through-sessionpage ${E}/main.ts -> ${E}/session/host.ts`])
  })

  test('type imports, tests, scripts and node built-ins do not count', () => {
    expect(entries(cruise({
      [`${E}/main.ts`]: [[`${E}/session/types.ts`, TYPE], [`${E}/session/types2.ts`, ['local', 'type-import']]],
      [`${E}/session/host.test.ts`]: [[`${E}/main.ts`, STATIC]],
      'scripts/build/x.mjs': [[`${E}/session/host.ts`, STATIC]],
      'packages/core/src/a.ts': [['node:fs', ['core']]],
    }))).toEqual([])
  })

  test.each([
    ['apps/desktop/src/session/shared/extensions/release/release-contract.d.mts', false],
    ['apps/desktop/src/session/shared/extensions/release/release-contract-web.d.mts', false],
    ['apps/desktop/src/session/shared/contract.test.ts', true],
    ['apps/desktop/src/session/shared/fixtures/contract.ts', true],
    ['apps/desktop/src/components/types.d.ts', true],
    ['apps/desktop/src/components/types.ts', false],
    ['packages/session-chat-ui/src/Turn.stories.tsx', true],
    ['packages/core/src/paths.ts', false],
    ['scripts/build/render.mjs', true],
  ])('treats %s as a graph leaf only when no architecture rule checks its imports', (path, leaf) => {
    expect(checkGraphLeaves.test(path)).toBe(leaf)
  })

  test('the session contract may import neutral types but cannot depend on a process', () => {
    const source = 'apps/desktop/src/session/shared/contract.ts'
    const renderer = 'apps/desktop/src/session/renderer/api.ts'
    const graph = cruise({
      [source]: [[`${E}/session/types.ts`, TYPE], [renderer, LAZY], ['packages/session-core/src/a.ts', TYPE]],
      'apps/desktop/src/session/shared/contract.test.ts': [['node:assert', STATIC]],
      'apps/desktop/src/session/shared/types.d.ts': [[renderer, TYPE]],
    })
    graph.modules[0].dependencies?.push(
      { module: 'electron', resolved: 'node_modules/electron/index.js' },
      { module: 'react/jsx-runtime', resolved: 'node_modules/react/jsx-runtime.js' },
      { module: '@renderer/lib/unknown', resolved: '@renderer/lib/unknown' },
      { module: '@main/later' },
      { module: 'node:crypto' },
      { module: 'fs', coreModule: true },
    )
    const rule = 'layer contract-imports-neutral'
    expect(entries(graph)).toEqual([
      ...[`${E}/session/types.ts`, renderer, '@main/later', '@renderer/lib/unknown', 'electron', 'fs', 'node:crypto', 'react/jsx-runtime']
        .map(target => `${rule} ${source} -> ${target}`),
      `${rule} apps/desktop/src/session/shared/types.d.ts -> ${renderer}`,
    ].sort())
  })

  test('an import made only through import() is labelled lazy and still counts', () => {
    expect(entries(cruise({
      [`${E}/main.ts`]: [[`${E}/session/a.ts`, LAZY], [`${E}/session/b.ts`, ['local', 'dynamic-import', 'import']]],
    }))).toEqual([
      `layer root-goes-through-sessionpage ${E}/main.ts -> ${E}/session/a.ts [lazy]`,
      `layer root-goes-through-sessionpage ${E}/main.ts -> ${E}/session/b.ts`,
    ])
  })

  test('foundation imports only what lies below the main process, and every main layer may import it', () => {
    expect(entries(cruise({
      [`${E}/foundation/window.ts`]: [['packages/core/src/a.ts', STATIC], ['apps/desktop/shared/b.ts', STATIC], [`${E}/main.ts`, STATIC]],
      [`${E}/session/host.ts`]: [[`${E}/foundation/window.ts`, STATIC]],
      [`${E}/sessionpage/adapter.ts`]: [[`${E}/foundation/window.ts`, STATIC]],
      'apps/desktop/src/App.tsx': [[`${E}/foundation/window.ts`, STATIC]],
    }))).toEqual([
      `layer foundation-imports-only-below ${E}/foundation/window.ts -> ${E}/main.ts`,
      `layer renderer-never-imports-main apps/desktop/src/App.tsx -> ${E}/foundation/window.ts`,
    ])
  })

  test('one import counts once even when two specifiers resolve to the same file', () => {
    const graph = cruise({ 'packages/core/src/a.ts': [['packages/session-core/src/b.ts', STATIC]] })
    graph.modules[0].dependencies?.push({ resolved: 'packages/session-core/src/b.ts', dependencyTypes: ['aliased', 'import'] })
    expect(entries(graph)).toEqual(['layer core-imports-only-core packages/core/src/a.ts -> packages/session-core/src/b.ts'])
  })
})

describe('cycles', () => {
  const a = `${E}/session/a.ts`
  const b = `${E}/session/b.ts`
  const c = `${E}/session/c.ts`

  test('every static import inside a group of files that import each other is an entry', () => {
    expect(entries(cruise({ [a]: [[b, STATIC]], [b]: [[c, STATIC]], [c]: [[a, STATIC]] }))).toEqual([
      `cycle ${a} -> ${b}`, `cycle ${b} -> ${c}`, `cycle ${c} -> ${a}`,
    ])
  })

  test('a cycle closed by import() or by a type import is not one', () => {
    expect(entries(cruise({ [a]: [[b, STATIC]], [b]: [[a, LAZY]] }))).toEqual([])
    expect(entries(cruise({ [a]: [[b, STATIC]], [b]: [[a, TYPE]] }))).toEqual([])
  })

  test('the entries do not depend on the order imports are listed in', () => {
    const forward = cruise({ [a]: [[b, STATIC], [c, TYPE]], [b]: [[a, STATIC], [c, STATIC]], [c]: [[b, STATIC]] })
    const reversed = cruise({ [c]: [[b, STATIC]], [b]: [[c, STATIC], [a, STATIC]], [a]: [[c, TYPE], [b, STATIC]] })
    expect(entries(reversed)).toEqual(entries(forward))
    expect(entries(forward)).toHaveLength(4)
  })

  test('report gives groups, modules in groups and imports in groups, with and without import()', () => {
    const graph = cruise({ [a]: [[b, STATIC]], [b]: [[a, STATIC], [c, STATIC]], [c]: [[b, LAZY]] })
    expect(report(graph).cycle).toEqual({ groups: 1, modules: 2, imports: 2 })
    expect(report(graph).cycleWithLazyImports).toEqual({ groups: 1, modules: 3, imports: 4 })
    expect(report(graph, [`${E}/session/c`]).cycleWithLazyImports).toEqual({ groups: 1, modules: 1, imports: 1 })
  })
})

describe('names root takes from the sessionpage facades', () => {
  const facade = (name: string) => `${E}/sessionpage/host-api/${name}.ts`
  const dependency = (name: string, from = '.') => ({ module: `${from}/sessionpage/host-api/${name}`, resolved: facade(name), dependencyTypes: STATIC })
  const graph: Cruise = {
    modules: [
      { source: `${E}/main.ts`, dependencies: [dependency('app-host'), dependency('asks')] },
      { source: `${E}/foundation/window.ts`, dependencies: [dependency('asks', '..')] },
      { source: `${E}/session/host.ts`, dependencies: [dependency('asks', '..')] },
      { source: `${E}/sessionpage/adapter.ts`, dependencies: [{ ...dependency('asks'), module: './host-api/asks' }] },
      { source: `${E}/main.test.ts`, dependencies: [dependency('asks')] },
      { source: facade('app-host'), dependencies: [] },
      { source: facade('asks'), dependencies: [] },
    ],
  }
  const sources: Record<string, string> = {
    [`${E}/main.ts`]: [
      `import { a, b as bee, type T } from './sessionpage/host-api/app-host'`,
      `import type { U, a as alsoA } from './sessionpage/host-api/app-host'`,
      `import * as asks from './sessionpage/host-api/asks'`,
      `export { c } from './sessionpage/host-api/asks'`,
      'export async function load() {',
      `  const { d } = await import('./sessionpage/host-api/app-host')`,
      `  const e = (await import('./sessionpage/host-api/app-host')).e`,
      '  return [a, bee, asks, d, e]',
      '}',
      `export type V = import('./sessionpage/host-api/app-host').V`,
    ].join('\n'),
    [`${E}/foundation/window.ts`]: `import { f } from '../sessionpage/host-api/asks'\nexport const g = f`,
  }
  const read = (path: string) => {
    if (!(path in sources)) throw new Error(`read outside root: ${path}`)
    return sources[path]
  }

  test('counts each name once per facade across import forms, for root files only', () => {
    expect(facadeNames(graph, read)).toEqual({
      names: 10,
      typeOnly: 3,
      importers: 2,
      byFacade: {
        'app-host.ts': { names: 7, typeOnly: 3, list: ['T', 'U', 'V', 'a', 'b', 'd', 'e'] },
        'asks.ts': { names: 3, typeOnly: 0, list: ['*', 'c', 'f'] },
      },
    })
  })

  test('the whole-tree report carries the count, an area report does not', () => {
    expect(report(graph, [], [], read).hostApiNames?.names).toBe(10)
    expect(report(graph, [`${E}/session/`])).not.toHaveProperty('hostApiNames')
  })
})

describe('baseline', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })
  const write = (graph: Cruise, lines: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'arch-ratchet-test-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'graph.json'), JSON.stringify(graph))
    writeFileSync(join(dir, 'baseline.txt'), `# header\n${lines.join('\n')}\n`)
    return { graph: join(dir, 'graph.json'), baseline: join(dir, 'baseline.txt') }
  }
  const run = (mode: string, files: { graph: string, baseline: string }) => {
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((line: string) => { errors.push(line) })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    return { status: main([mode, '--graph', files.graph, '--baseline', files.baseline]), errors: errors.join('\n') }
  }
  const upward = `layer root-goes-through-sessionpage ${E}/main.ts -> ${E}/session/host.ts`
  const graph = cruise({ [`${E}/main.ts`]: [[`${E}/session/host.ts`, STATIC]] })

  test('check passes when the code matches the baseline', () => {
    expect(run('check', write(graph, [upward])).status).toBe(0)
  })

  test('check fails on a new violation and names the import and the rule', () => {
    const { status, errors } = run('check', write(graph, []))
    expect(status).toBe(1)
    expect(errors).toContain(`${E}/main.ts imports ${E}/session/host.ts`)
    expect(errors).toContain('This breaks root-goes-through-sessionpage')
  })

  test('check fails on a listed entry that is fixed and says to remove the line', () => {
    const { status, errors } = run('check', write(cruise({}), [upward]))
    expect(status).toBe(1)
    expect(errors).toContain('This is fixed: remove this line from')
  })

  test('prune removes fixed entries and never adds new ones', () => {
    const fixed = `cycle ${E}/session/a.ts -> ${E}/session/b.ts`
    const files = write(cruise({ 'packages/core/src/a.ts': [['packages/session-core/src/b.ts', STATIC]] }), [upward, fixed])
    expect(run('prune', files).status).toBe(0)
    expect(readFileSync(files.baseline, 'utf8').split('\n').filter(line => line && !line.startsWith('#'))).toEqual([])
  })

  test('turning a listed static import into import() is neither new nor fixed', () => {
    expect(compare([`${upward} [lazy]`], [upward])).toEqual({ added: [], fixed: [] })
  })

  test('each failure is explained in one instruction', () => {
    expect(explain(upward, 'added').split('\n')[1]).toMatch(/^ {2}This breaks root-goes-through-sessionpage \(.+\): remove the import or move the code/)
    expect(explain(`cycle ${E}/session/a.ts -> ${E}/session/b.ts`, 'added').split('\n')[1]).toMatch(/^ {2}This import closes a cycle/)
    expect(explain(upward, 'fixed', 'baseline.txt').split('\n')[1]).toBe('  This is fixed: remove this line from baseline.txt (or run node scripts/checks/arch-ratchet.mts prune).')
  })
})
