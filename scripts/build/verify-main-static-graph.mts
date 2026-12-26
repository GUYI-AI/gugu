import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// @@@4865 会话页主进程图只能在 main.ts 定好 userData / GUGU_HOME 之后才求值 —— 它的模块顶层就按 GUGU_HOME
// 算路径并留住(dependency-managers.ts:localDependencyManager 的 ownedMiseBinDirs、ensureUserBinDirsInPath)。
// 产物里 main.ts 静态 require 的 chunk 全提到文件顶部,早于它的正文;从源码看不出来,所以查产物:
// 从 main.js 和它 import() 的 main.ts 顺着静态 require 走一遍,碰到这些顶层语句就红。#751 曾把它拉进来 ⇒ 隔离实例与 beta 上
// 「装好了但找不到程序」。
const LOAD_TIME_HOME_READERS = [/^(?:const|var|let) localDependencyManager = new /m, /^(?:[\w$]+\.)?ensureUserBinDirsInPath\(\);$/m]

const STATIC_REQUIRE = /^(?:const [\w$]+ = )?require\("\.\/([^"]+\.js)"\);$/gm
const ANY_REQUIRE = /\brequire\("\.\/([^"]+\.js)"\)/g

/** The built files that load with `file`, itself included. */
function loadedWith(distElectronDir: string, start: readonly string[]): Map<string, string> {
  const sources = new Map<string, string>()
  const queue = [...start]
  while (queue.length > 0) {
    const file = queue.shift()!
    const path = join(distElectronDir, file)
    if (sources.has(file) || !existsSync(path)) continue
    const source = readFileSync(path, 'utf8')
    sources.set(file, source)
    for (const [, dep] of source.matchAll(STATIC_REQUIRE)) queue.push(dep)
  }
  return sources
}

/** main.js is window-entry.ts, whose only import() is main.ts. */
export function assertMainStaticGraph(distElectronDir: string): { main: string[]; launch: string[] } {
  const entry = readFileSync(join(distElectronDir, 'main.js'), 'utf8')
  const main = loadedWith(distElectronDir, ['main.js', ...[...entry.matchAll(ANY_REQUIRE)].map(([, file]) => file)])
  for (const [file, source] of main) {
    const reader = LOAD_TIME_HOME_READERS.find((re) => re.test(source))
    if (reader) {
      throw new Error(
        `main.ts statically loads ${file}, whose top level reads GUGU_HOME (${reader}) before main.ts sets it; load it with import() instead`,
      )
    }
  }
  const launch = loadedWith(distElectronDir, [...main.keys(), 'emdash-main-bridge.js'])
  // The session part is the one that reads it. Not found there, the patterns above no longer match what the bundler writes.
  if (!LOAD_TIME_HOME_READERS.every((re) => [...launch.values()].some((source) => re.test(source)))) {
    throw new Error('LOAD_TIME_HOME_READERS in verify-main-static-graph.mts match nothing in the built app any more; update them')
  }
  return { main: [...main.keys()], launch: [...launch.keys()] }
}

if (process.argv[1] && process.argv[1].endsWith('verify-main-static-graph.mts')) {
  const distElectronDir = process.argv[2]
  if (!distElectronDir) throw new Error('usage: node scripts/build/verify-main-static-graph.mts <dist-electron>')
  const { main, launch } = assertMainStaticGraph(distElectronDir)
  process.stdout.write(`[main static graph] ${main.length} file(s) load with main.ts, none read GUGU_HOME; ${launch.length} to open the app\n`)
}
