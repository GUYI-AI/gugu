#!/usr/bin/env node

// iOS 源码漏进工程:Beta 053f0f93 的 device archive 红在 xcodebuild exit 65 ——
// 1ceb71cf1f 新增了 Host/GuguIOSSessionHost.swift,HostService / RealtimeHost 都用它,但 project.pbxproj 里没有它,
// App target 不编它,「cannot find type 'GuguIOSSessionHost' in scope」。
// PR 阶段没人编 App target(scripts/test/ios-*.sh 直接 swiftc 列出的文件,看不见工程),所以只有发版才红。
//
// 规则:apps/mobile/ios 下每个 .swift 都必须被 App target 编译(pbxproj 里有它的 fileRef,且在 Sources 里),
// 除了两类明确不进 target 的:
//  - `*Tests/` 目录:swiftc 测试入口(scripts/test/ios-*.sh 编译),
//  - 自带 Package.swift 的 SPM 包目录:由包自己编译。
//
// 扫 git 树不扫工作区,与其它棘轮同一口径。

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { basename, dirname, resolve } from 'node:path'

const IOS_ROOT = 'apps/mobile/ios/'
const PROJECT = 'apps/mobile/ios/App/App.xcodeproj/project.pbxproj'

/**
 * @param {string[]} paths 仓库相对路径
 * @param {string} project project.pbxproj 内容
 * @returns {{ path: string, missing: 'file-reference' | 'sources-phase' }[]}
 */
export function findUncompiledSwift(paths, project) {
  const packages = paths.filter((p) => p.startsWith(IOS_ROOT) && basename(p) === 'Package.swift').map((p) => dirname(p) + '/')
  const owned = paths.filter((p) => p.startsWith(IOS_ROOT) && p.endsWith('.swift')
    && !p.slice(IOS_ROOT.length).split('/').slice(0, -1).some((dir) => dir.endsWith('Tests'))
    && !packages.some((dir) => p.startsWith(dir)))
  /** @type {{ path: string, missing: 'file-reference' | 'sources-phase' }[]} */
  const hits = []
  for (const path of owned.sort()) {
    const name = basename(path)
    if (!project.includes(`path = ${name};`) && !project.includes(`path = "${name}";`)) hits.push({ path, missing: 'file-reference' })
    else if (!project.includes(`/* ${name} in Sources */`)) hits.push({ path, missing: 'sources-phase' })
  }
  return hits
}

function main() {
  const tracked = execFileSync('git', ['ls-files', '-z', IOS_ROOT], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean)
  const swift = tracked.filter((p) => p.endsWith('.swift')).length
  // 扫描面写出来:「0 命中」若来自一份空清单,那是仪器坏了不是仓库干净。
  console.log(`ios-project-sources: scanned=${swift} swift file(s)`)
  if (swift === 0) {
    console.error(`::error::git ls-files ${IOS_ROOT} 没有 .swift —— 判据没有扫描面,读数作废`)
    process.exit(1)
  }
  const hits = findUncompiledSwift(tracked, readFileSync(PROJECT, 'utf8'))
  if (hits.length === 0) return
  for (const { path, missing } of hits) {
    const why = missing === 'file-reference' ? 'project.pbxproj 里没有它' : 'project.pbxproj 引用了它,但它不在 App target 的 Sources 里'
    console.error(`::error file=${path}::${why} —— App target 不编译它,发版的 xcodebuild archive 会红`)
  }
  console.error('::error::在 Xcode 里把文件加进 App target(或照现有条目补 PBXFileReference / PBXBuildFile / group / Sources 四处)。')
  process.exit(1)
}

const entry = process.argv[1]
if (entry && fileURLToPath(import.meta.url) === resolve(entry)) main()
