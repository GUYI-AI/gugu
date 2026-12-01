// Architecture ratchet: the wrong-layer imports and import cycles that exist today are listed in arch-baseline.txt.
// A change may remove lines but never add one.
//   node scripts/checks/arch-ratchet.mts check    fails on a new entry, or on a listed entry that no longer exists
//   node scripts/checks/arch-ratchet.mts prune    removes listed entries that no longer exist; never adds one
//   node scripts/checks/arch-ratchet.mts report [--include <path prefix>]... [--exclude <path prefix>]...
//   node scripts/checks/arch-ratchet.mts init     writes the baseline from scratch (only when the rules change)
// Every mode runs dependency-cruiser over apps/, packages/ and scripts/ unless --graph <depcruise.json> is given;
// --baseline <file> replaces scripts/checks/arch-baseline.txt.
import { spawnSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

type Dependency = { resolved?: string; dependencyTypes?: string[]; coreModule?: boolean }
export type Cruise = { modules: { source: string; dependencies?: Dependency[] }[]; summary?: { totalCruised?: number } }

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
const BASELINE = 'scripts/checks/arch-baseline.txt'
const CONFIG = 'scripts/checks/arch-depcruise.cjs'

const D = 'apps/desktop/'
const NON_PRODUCTION = /(^|\/)(\.storybook|storybook|session-tooling|tooling|scripts)\/|\.d\.[cm]?ts$|^tests\/|^scripts\//
const TEST = /(\.(test|spec|stories)\.[cm]?[jt]sx?$)|(^|\/)(tests?|__tests__|test-support|fixtures)\//
export const isProduction = (path: string) => (path.startsWith('apps/') || path.startsWith('packages/'))
  && !path.includes('/node_modules/') && !TEST.test(path) && !NON_PRODUCTION.test(path)

// A file's layer is the first matching prefix.
const LAYERS: [prefix: string, layer: string][] = [
  ['packages/core/', 'core'],
  ['packages/session-', 'session-packages'],
  [`${D}electron/foundation/`, 'main:foundation'],
  [`${D}electron/sessionpage/`, 'main:sessionpage'],
  [`${D}electron/session/`, 'main:session'],
  [`${D}electron/`, 'main:root'],
  [`${D}src/session/shared/`, 'contract'],
  [`${D}src/`, 'renderer'],
  [`${D}shared/`, 'desktop-shared'],
  ['apps/mobile/runtime/', 'mobile-runtime'],
]
export const layerOf = (path: string) => LAYERS.find(([prefix]) => path.startsWith(prefix))?.[1] ?? 'other'
const MAIN = ['main:root', 'main:session', 'main:sessionpage', 'main:foundation']
const BELOW_MAIN = ['core', 'session-packages', 'desktop-shared']

// An import counts once, under the first rule it breaks.
export const RULES: { id: string, from: string[], forbids: (to: string) => boolean, why: string }[] = [
  { id: 'core-imports-only-core', from: ['core'], forbids: to => to !== 'core',
    why: 'packages/core imports nothing else from this repo' },
  { id: 'packages-never-import-apps', from: ['session-packages'], forbids: to => to !== 'core' && to !== 'session-packages',
    why: 'packages/session-* import only packages/core and each other' },
  { id: 'session-is-self-contained', from: ['main:session'], forbids: to => to === 'main:root' || to === 'main:sessionpage',
    why: 'electron/session does not import the rest of the main process' },
  { id: 'root-goes-through-sessionpage', from: ['main:root'], forbids: to => to === 'main:session',
    why: 'the main process reaches electron/session only through electron/sessionpage' },
  { id: 'main-never-imports-renderer', from: MAIN, forbids: to => to === 'renderer',
    why: 'main-process code does not import renderer code; src/session/shared is the shared contract' },
  { id: 'renderer-never-imports-main', from: ['renderer', 'contract'], forbids: to => MAIN.includes(to),
    why: 'renderer code does not import electron/' },
  { id: 'desktop-shared-is-neutral', from: ['desktop-shared'], forbids: to => MAIN.includes(to) || to === 'renderer',
    why: 'apps/desktop/shared is used by both processes and imports neither' },
  { id: 'mobile-runtime-never-imports-electron', from: ['mobile-runtime'], forbids: to => MAIN.includes(to),
    why: 'the phone runtime does not import electron/' },
  { id: 'foundation-imports-only-below', from: ['main:foundation'], forbids: to => !BELOW_MAIN.includes(to) && to !== 'main:foundation',
    why: 'electron/foundation imports only packages/core, packages/session-*, apps/desktop/shared and npm packages' },
]

const TYPE_ONLY = ['type-only', 'type-import', 'pre-compilation-only']
const STATIC = ['import', 'require', 'export', 'import-equals']
type Edge = { from: string, to: string, kinds: string[] }
const isLazy = (edge: Edge) => edge.kinds.includes('dynamic-import') && !edge.kinds.some(kind => STATIC.includes(kind))

/** Production-to-production imports that exist at run time, one per (from, to) with their kinds merged. */
function productionEdges(cruise: Cruise): Edge[] {
  const edges = new Map<string, Edge>()
  for (const module of cruise.modules) {
    if (!isProduction(module.source)) continue
    for (const dependency of module.dependencies ?? []) {
      const to = dependency.resolved
      const kinds = dependency.dependencyTypes ?? []
      if (dependency.coreModule || !to || !isProduction(to) || to === module.source) continue
      if (kinds.some(kind => TYPE_ONLY.includes(kind))) continue
      const id = `${module.source}\0${to}`
      const seen = edges.get(id)
      if (seen) seen.kinds = [...new Set([...seen.kinds, ...kinds])]
      else edges.set(id, { from: module.source, to, kinds })
    }
  }
  return [...edges.values()]
}

/** Groups of files that import each other (strongly connected components of two or more): file -> group id. */
function cycleGroups(edges: Edge[]): Map<string, number> {
  const graph = new Map<string, string[]>()
  for (const edge of edges) graph.set(edge.from, [...(graph.get(edge.from) ?? []), edge.to])
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const group = new Map<string, number>()
  let next = 0
  let groups = 0
  for (const root of graph.keys()) {
    if (index.has(root)) continue
    const work: [string, number][] = [[root, 0]]
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const node = frame[0]
      if (!index.has(node)) {
        index.set(node, next)
        low.set(node, next++)
        stack.push(node)
        onStack.add(node)
      }
      const targets = graph.get(node) ?? []
      if (frame[1] < targets.length) {
        const target = targets[frame[1]++]
        if (!index.has(target)) work.push([target, 0])
        else if (onStack.has(target)) low.set(node, Math.min(low.get(node) ?? 0, index.get(target) ?? 0))
        continue
      }
      work.pop()
      const parent = work.at(-1)?.[0]
      if (parent !== undefined) low.set(parent, Math.min(low.get(parent) ?? 0, low.get(node) ?? 0))
      if (low.get(node) !== index.get(node)) continue
      const members: string[] = []
      let member: string | undefined
      do {
        member = stack.pop()
        if (member === undefined) break
        onStack.delete(member)
        members.push(member)
      } while (member !== node)
      if (members.length > 1) {
        for (const each of members) group.set(each, groups)
        groups++
      }
    }
  }
  return group
}

function cycles(edges: Edge[]) {
  const group = cycleGroups(edges)
  return { group, edges: edges.filter(edge => group.has(edge.from) && group.get(edge.from) === group.get(edge.to)) }
}

/**
 * Baseline entries, sorted. `layer <rule> <from> -> <to>`: a production import (static, `import()`, `require`,
 * re-export) that breaks a rule; ` [lazy]` marks one made only through `import()` and is not part of its identity.
 * `cycle <from> -> <to>`: a static import whose two ends are in the same group of files that import each other.
 * Lazy `import()` causes no load-order problem and is left out of the cycle entries. dependency-cruiser's own
 * no-circular rule is not used: it records one cycle per import, filters that one cycle and merges cycles over the
 * same files, so its count moves when unrelated imports change order.
 */
export function entries(cruise: Cruise): string[] {
  const edges = productionEdges(cruise)
  const out: string[] = []
  for (const edge of edges) {
    const fromLayer = layerOf(edge.from)
    const rule = RULES.find(each => each.from.includes(fromLayer) && each.forbids(layerOf(edge.to)))
    if (rule) out.push(`layer ${rule.id} ${edge.from} -> ${edge.to}${isLazy(edge) ? ' [lazy]' : ''}`)
  }
  for (const edge of cycles(edges.filter(each => !isLazy(each))).edges) out.push(`cycle ${edge.from} -> ${edge.to}`)
  return out.sort()
}

const identity = (entry: string) => entry.replace(/ \[lazy\]$/, '')
const importer = (entry: string) => entry.split(' ')[entry.startsWith('layer ') ? 2 : 1]

export function compare(now: string[], baseline: string[]) {
  const current = new Set(now.map(identity))
  const listed = new Set(baseline.map(identity))
  return { added: now.filter(entry => !listed.has(identity(entry))), fixed: baseline.filter(entry => !current.has(identity(entry))) }
}

/** One instruction per failure. */
export function explain(entry: string, kind: 'added' | 'fixed', baselinePath = BASELINE): string {
  if (kind === 'fixed') return `${entry}\n  This is fixed: remove this line from ${baselinePath} (or run node scripts/checks/arch-ratchet.mts prune).`
  const parts = identity(entry).split(' ')
  if (parts[0] === 'layer') {
    const rule = RULES.find(each => each.id === parts[1])
    return `${parts[2]} imports ${parts[4]}${entry.endsWith('[lazy]') ? ' through import()' : ''}\n`
      + `  This breaks ${parts[1]} (${rule?.why}): remove the import or move the code to a layer that may use it.`
  }
  return `${parts[1]} imports ${parts[3]}\n`
    + '  This import closes a cycle (the two files reach each other through imports): move what both need into a module neither imports back.'
}

export function report(cruise: Cruise, include: string[] = [], exclude: string[] = []) {
  const inScope = (path: string) => (include.length === 0 || include.some(prefix => path.startsWith(prefix)))
    && !exclude.some(prefix => path.startsWith(prefix))
  const layer = entries(cruise).filter(entry => entry.startsWith('layer ') && inScope(importer(entry)))
  const byRule: Record<string, { static: number, lazy: number }> = {}
  for (const entry of layer) {
    const counts = byRule[entry.split(' ')[1]] ??= { static: 0, lazy: 0 }
    counts[entry.endsWith('[lazy]') ? 'lazy' : 'static']++
  }
  const edges = productionEdges(cruise)
  const summarize = (subset: Edge[]) => {
    const { group, edges: inGroups } = cycles(subset)
    const files = [...group.keys()].filter(inScope)
    return { groups: new Set(files.map(file => group.get(file))).size, modules: files.length, imports: inGroups.filter(edge => inScope(edge.from)).length }
  }
  const lazy = layer.filter(entry => entry.endsWith('[lazy]')).length
  return {
    modules: cruise.summary?.totalCruised,
    layer: { total: layer.length, static: layer.length - lazy, lazy, files: new Set(layer.map(importer)).size, byRule },
    cycle: summarize(edges.filter(edge => !isLazy(edge))),
    cycleWithLazyImports: summarize(edges),
  }
}

const HEADER = [
  '# Wrong-layer imports and import cycles that exist today: lines may be removed, never added.',
  '# Rules and definitions: scripts/checks/arch-ratchet.mts. After a fix: node scripts/checks/arch-ratchet.mts prune',
]
const readBaseline = (path: string) => readFileSync(path, 'utf8').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'))
const writeBaseline = (path: string, lines: string[]) => writeFileSync(path, `${[...HEADER, ...[...lines].sort()].join('\n')}\n`)

/** Runs dependency-cruiser (graph only, no rules of its own) and returns its JSON result. */
function cruiseRepo(): Cruise {
  const dir = mkdtempSync(join(tmpdir(), 'arch-ratchet-'))
  const out = join(dir, 'depcruise.json')
  const fd = openSync(out, 'w')
  try {
    const bin = join(ROOT, 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs')
    const run = spawnSync(process.execPath, ['--max-old-space-size=4096', bin, 'apps', 'packages', 'scripts', '--config', CONFIG, '--output-type', 'json'],
      { cwd: ROOT, stdio: ['ignore', fd, 'inherit'] })
    if (run.status !== 0) throw new Error(`dependency-cruiser exited with ${run.status ?? run.signal}`)
    return JSON.parse(readFileSync(out, 'utf8')) as Cruise
  } finally {
    closeSync(fd)
    rmSync(dir, { recursive: true, force: true })
  }
}

export function main(argv: string[]): number {
  const [mode, ...rest] = argv
  const values = (flag: string) => rest.flatMap((value, i) => (rest[i - 1] === flag ? [value] : []))
  const graph = values('--graph')[0]
  const baseline = values('--baseline')[0] ?? join(ROOT, BASELINE)
  const near = relative(process.cwd(), baseline)
  const shown = near && !near.startsWith('..') ? near : baseline
  if (!['check', 'prune', 'report', 'init'].includes(mode ?? '')) {
    console.error('usage: node scripts/checks/arch-ratchet.mts check|prune|report|init [--graph depcruise.json] [--baseline file]')
    return 2
  }
  const cruise = graph ? JSON.parse(readFileSync(graph, 'utf8')) as Cruise : cruiseRepo()
  if (mode === 'report') {
    console.log(JSON.stringify(report(cruise, values('--include'), values('--exclude')), null, 1))
    return 0
  }
  const now = entries(cruise)
  if (mode === 'init') {
    writeBaseline(baseline, now)
    console.log(`arch ratchet: wrote ${now.length} entries to ${shown}`)
    return 0
  }
  const listed = readBaseline(baseline)
  const { added, fixed } = compare(now, listed)
  if (mode === 'prune') {
    const gone = new Set(fixed.map(identity))
    const current = new Map(now.map(entry => [identity(entry), entry]))
    writeBaseline(baseline, listed.filter(entry => !gone.has(identity(entry))).map(entry => current.get(identity(entry)) ?? entry))
    console.log(`arch ratchet: removed ${fixed.length} fixed entries from ${shown}, ${listed.length - fixed.length} remain`)
    if (added.length > 0) console.log(`arch ratchet: ${added.length} new entries were not added; check fails until the code drops them`)
    return 0
  }
  for (const entry of added) console.error(`arch ratchet, new: ${explain(entry, 'added', shown)}`)
  for (const entry of fixed) console.error(`arch ratchet, fixed: ${explain(entry, 'fixed', shown)}`)
  if (added.length + fixed.length > 0) console.error(`arch ratchet: ${added.length} new, ${fixed.length} fixed but still listed in ${shown}`)
  return added.length + fixed.length > 0 ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2))
