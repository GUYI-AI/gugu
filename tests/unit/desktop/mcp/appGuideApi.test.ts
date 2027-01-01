// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { createGugu } from '../../../../apps/desktop/src/session/app-runtime/create-gugu'
import type { filesApi } from '../../../../apps/desktop/src/session/app-runtime/create-gugu-files'
import type { appSurfacesApi } from '../../../../apps/desktop/src/session/app-runtime/app-surfaces'
import type { taskPagesApi } from '../../../../apps/desktop/src/session/app-runtime/session-app-pages'
import type { projectionSources } from '../../../../apps/desktop/src/session/app-runtime/projection-source'
import type { mountProjection } from '../../../../apps/desktop/src/session/app-runtime/projection-view'
import type { GuguApi, GuguFiles, GuguPages, GuguProjection } from '../../../../apps/desktop/src/session/app-runtime/gugu-api'
import { STAMP } from '../../../../apps/desktop/src/session/app-runtime/tools-host'
import { APP_CREDENTIAL_HEADERS } from '../../../../apps/desktop/src/session/shared/extensions/app-credentials'
import { DISPATCH_GONE, DISPATCH_OFFERS } from '../../../../apps/desktop/src/session/shared/extensions/app-dispatch-core'
import { apiMembers, hosts, manifestFields, pageFiles, readPage, tableOf, tablesIn, TOOL_ARGS, withTables } from './appGuideTables'

// gugu-api.ts against `gugu` itself: the same members, and calls the runtime's own code takes as written there. What an App
// can call, put in manifest.json or be answered with is on exactly one page.

const tables = pageFiles().flatMap((file) => tablesIn(readPage(file)))
/** The names the pages' tables of one kind list, all of them, so that a second one shows. */
const listed = (kind: string, path?: string) => tables.map((table) => table.split(' ')).filter(([name, first]) => name === kind && (path === undefined || first === path)).flatMap((words) => words.slice(path === undefined ? 1 : 2)).sort()

describe('window.gugu and the App guide', () => {
  it('gugu-api.ts has what gugu has, and nothing else', () => {
    const there = new Set(Object.values(hosts()).flatMap((members) => [...members]))
    const declared = new Set(apiMembers().keys())
    const internal = ['chooseDevice', 'deviceCard', 'chooseMember', 'chooseAgent', 'agentCard', ...Object.keys(DISPATCH_GONE)]
    expect([...there].filter((name) => !declared.has(name) && !internal.includes(name)).sort()).toEqual([])
    expect([...declared].filter((name) => !there.has(name)).sort()).toEqual([])
  })

  it('every call is on one page', () => {
    expect(listed('calls')).toEqual([...apiMembers().keys()].sort())
  })

  it('every manifest field is on one page', () => {
    for (const path of ['', 'permissions', 'contributes', 'contributes.tabs'] as const) expect(listed('manifest', path || '-'), path).toEqual(Object.keys(manifestFields(path)).sort())
  })

  it('every argument of the App tools is on the page of its tool', () => {
    const pageOf = { app_install: 'publish/share.md', app_pack: 'publish/share.md', app_manage: 'publish/fork.md' } as Record<string, string>
    for (const [tool, args] of Object.entries(TOOL_ARGS)) {
      const text = withTables(readPage(pageOf[tool]!))
      expect(Object.keys(args).filter((name) => !text.includes(`\`${name}\``)), tool).toEqual([])
    }
  })

  it('what a tool is told of its call, on both pages that say it', () => {
    const [tools, programs] = [readPage('agents.md'), readPage('computer/programs.md')]
    expect(Object.keys(STAMP).filter((field) => !tools.includes(`\`${field}\``))).toEqual([])
    expect(Object.values(STAMP).filter((key) => !programs.includes(`\`${key}\``))).toEqual([])
  })

  it('what dispatch offers, and the headers a credential goes in', () => {
    const handOver = readPage('agents/hand-over.md')
    expect(DISPATCH_OFFERS.filter((offer) => !handOver.includes(`\`${offer}\``))).toEqual([])
    const headers = withTables(readPage('data/credentials.md'))
    expect(APP_CREDENTIAL_HEADERS.filter((header) => !headers.includes(`\`${header}\``))).toEqual([])
  })

  it('is red for a call nothing declares', () => {
    expect(() => tableOf('calls frobnicate')).toThrow('gugu.frobnicate is not in gugu-api.ts')
    expect(() => tableOf('manifest - frobnicate')).toThrow('has no words')
  })
})

/** Compiles only while the runtime's own functions take and answer what gugu-api.ts says. */
type Fits<Made extends Said, Said> = [Made, Said]
export type Checked = [
  Fits<Pick<Required<ReturnType<typeof filesApi>>, Exclude<keyof GuguFiles, 'open'>>, Omit<GuguFiles, 'open'>>,
  Fits<ReturnType<typeof taskPagesApi>['acquire'], GuguPages['acquire']>,
  Fits<ReturnType<typeof projectionSources>['create'], GuguProjection['create']>,
  Fits<Awaited<ReturnType<typeof mountProjection>>, Awaited<ReturnType<GuguProjection['mount']>>>,
  Fits<ReturnType<typeof appSurfacesApi>, object>,
  Fits<ReturnType<typeof createGugu>, Readonly<Record<string, unknown>>>,
  keyof GuguApi,
]
