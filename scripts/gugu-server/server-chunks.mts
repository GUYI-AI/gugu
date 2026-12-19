// @@@server-chunks - Which top-level files of dist-electron the gugu-server package carries. The one answer: the package
// copies these (build-gugu-server.mjs), its gate scans these (runtime-packages.mts assertRuntimeSpecifiersResolve), and
// the PR check scans these (scripts/checks/check-server-runtime-modules.mts).
//
// The desktop and the server share one main-process build (product-build-entries.mts). Its entries are the files no
// other file loads: the window's main.js, the server's server.js, the bridge and the workers the main process starts by
// path. The server package carries every entry but the window's, and every chunk they load, statically or through a
// dynamic import whose target is a literal. A chunk only the window's entry loads stays out.
//
// A load whose target is not a literal (a computed path, a variable) stops this with an error: the chunk it loads could
// not be told, and a server missing a chunk fails at run time. The one exception is NON_CHUNK_LOADS, each named by the
// file and its exact text, with what it loads; an exception that no longer matches is an error too.
// Dependency-free: packaging-only jobs have the scripts and the compiled output, not node_modules.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The desktop window's entry (apps/desktop/electron/window-entry.ts): the one entry the server package leaves out. */
export const WINDOW_ENTRY = 'main.js'
export const SERVER_ENTRY = 'server.js'

/** Loads whose target is computed at run time and is not a chunk of this build. */
export const NON_CHUNK_LOADS: readonly { file: string; text: string; loads: string }[] = [
  {
    // claude-managed-settings-worker.ts: the parent passes the path of the Claude Agent SDK installed in node_modules.
    file: 'claude-managed-settings.js',
    text: 'import((0, node_url.pathToFileURL)(request.sdkEntry).href)',
    loads: "the Claude Agent SDK's entry, resolved from node_modules by the parent process",
  },
]

const JS_FILE = /\.(c|m)?js$/
// A call of `require` (or a createRequire result rollup renamed `_require`, `require$1`), `import(…)`, or `….resolve(…)`
// of such a require, not a property or method of something else.
const LOAD = /(?<![\w$.])(?:(_?require(?:\$\d+)?)(\.resolve)?|import)\s*\(/g
// `name(params) {` at the start of a line: a method definition named `require` / `import`, not a call.
const METHOD = /^[ \t]*(?:async[ \t]+)?$/
const STRING = /^(["'])((?:\\.|(?!\1)[^\\\n])*)\1\s*\)/

export interface ServerChunks {
  /** The files the server package carries, sorted. */
  files: string[]
  /** Top-level JS files left out: the window's entry and what only it loads. */
  omitted: string[]
}

/** Every top-level sibling file `source` loads by a literal `./name`; throws on a load whose target it cannot tell. */
export function chunkLoads(file: string, source: string): string[] {
  const loads = new Set<string>()
  const allowed = NON_CHUNK_LOADS.filter(load => load.file === file)
  const used = new Set<string>()
  for (const match of source.matchAll(LOAD)) {
    const at = match.index
    const lineStart = source.lastIndexOf('\n', at) + 1
    const rest = source.slice(at + match[0].length)
    // A method named require/import: `require(id) {`.
    if (METHOD.test(source.slice(lineStart, at)) && /^[^()]*\)\s*\{/.test(rest)) continue
    // Inside a string of generated code (`"require(\"ajv/…\")"`): the argument opens with an escaped quote.
    if (/^\s*\\["']/.test(rest)) continue
    const literal = rest.match(STRING)
    if (literal) {
      const target = literal[2]
      if (target.startsWith('./') && !target.slice(2).includes('/')) loads.add(target.slice(2))
      continue
    }
    const exception = allowed.find(load => source.startsWith(load.text, at))
    if (exception) { used.add(exception.text); continue }
    const line = source.slice(0, at).split('\n').length
    throw new Error(`${file}:${line}: loads a target that is not a literal, so the chunk it loads cannot be told: ${source.slice(at, at + 80).split('\n')[0]}`)
  }
  for (const load of allowed) {
    if (!used.has(load.text)) throw new Error(`${file}: NON_CHUNK_LOADS names \`${load.text}\`, which it no longer contains`)
  }
  return [...loads]
}

/** The server package's share of a built dist-electron (see the top of this file). */
export function serverChunks(distDir: string): ServerChunks {
  const all = readdirSync(distDir, { withFileTypes: true }).filter(entry => entry.isFile() && JS_FILE.test(entry.name)).map(entry => entry.name)
  const present = new Set(all)
  const files = new Set(NON_CHUNK_LOADS.map(load => load.file))
  for (const file of files) if (!present.has(file)) throw new Error(`NON_CHUNK_LOADS names ${file}, which the build no longer has`)
  const edges = new Map<string, string[]>()
  const loaded = new Set<string>()
  for (const file of all) {
    const targets = chunkLoads(file, readFileSync(join(distDir, file), 'utf8'))
    for (const target of targets) {
      if (!present.has(target)) throw new Error(`${file} loads ./${target}, which the build does not have`)
      loaded.add(target)
    }
    edges.set(file, targets)
  }
  const entries = all.filter(file => !loaded.has(file))
  // Absent in a server package: it was left out when the package was made, and the gate scans that package.
  if (loaded.has(WINDOW_ENTRY)) throw new Error(`${WINDOW_ENTRY} is not an entry of this build (no file may load it)`)
  if (!entries.includes(SERVER_ENTRY)) throw new Error(`${SERVER_ENTRY} is not an entry of this build`)
  const carried = new Set<string>()
  const queue = entries.filter(file => file !== WINDOW_ENTRY)
  while (queue.length > 0) {
    const file = queue.pop()!
    if (carried.has(file)) continue
    carried.add(file)
    queue.push(...edges.get(file)!)
  }
  return { files: [...carried].sort(), omitted: all.filter(file => !carried.has(file)).sort() }
}
