import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// @ts-expect-error -- 守卫脚本是 .mjs,没有类型声明;这里只吃它导出的那个纯函数。
import { findUncompiledSwift } from '../../../scripts/checks/check-ios-project-sources.mjs'

// 阳控拿真实例喂:Beta 053f0f93 的 device archive 红在「project.pbxproj 里没有 GuguIOSSessionHost.swift」上;
// 从当前工程删掉它的四行,就是 1ceb71cf1f 之后那份工程(CI 浅克隆读不到旧提交,所以不 git show 旧版本)。
const tracked = execFileSync('git', ['ls-files', 'apps/mobile/ios/'], { encoding: 'utf8' }).split('\n').filter(Boolean)
const current = readFileSync('apps/mobile/ios/App/App.xcodeproj/project.pbxproj', 'utf8')

describe('findUncompiledSwift (iOS sources missing from the App target)', () => {
  it('reports the file the Beta 053f0f93 archive could not find', () => {
    const broken = current.split('\n').filter(line => !line.includes('GuguIOSSessionHost.swift')).join('\n')
    expect(findUncompiledSwift(tracked, broken)).toContainEqual({ path: 'apps/mobile/ios/Host/GuguIOSSessionHost.swift', missing: 'file-reference' })
  })

  it('passes the current project and skips swiftc test entries and Swift packages', () => {
    expect(findUncompiledSwift(tracked, current)).toEqual([])
    const paths = ['apps/mobile/ios/HostTests/Checks.swift', 'apps/mobile/ios/Pkg/Package.swift', 'apps/mobile/ios/Pkg/Sources/A.swift']
    expect(findUncompiledSwift(paths, '')).toEqual([])
  })

  it('reports a referenced file that is not compiled', () => {
    const paths = ['apps/mobile/ios/Host/New.swift']
    expect(findUncompiledSwift(paths, 'path = New.swift;')).toEqual([{ path: paths[0], missing: 'sources-phase' }])
  })
})
