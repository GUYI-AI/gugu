import { describe, expect, it } from 'vitest'
import { launchChunks } from '../../../scripts/build/main-chunking.mts'

const app = '/repo/apps/desktop/electron'
const graph: Record<string, { isEntry?: boolean; importedIds?: string[]; dynamicallyImportedIds?: string[] }> = {
  [`${app}/window-entry.ts`]: { isEntry: true },
  [`${app}/main.ts`]: { importedIds: [`${app}/tray.ts`, `${app}/both.ts`, `${app}/lock.ts`, `${app}/server/keeper.ts`] },
  [`${app}/sessionpage/emdash-main-bridge.ts`]: { isEntry: true, importedIds: [`${app}/home.ts`, `${app}/both.ts`, `${app}/git.ts`] },
  [`${app}/server-entry.ts`]: { isEntry: true, importedIds: [`${app}/lock.ts`, `${app}/server/layout.ts`],
    dynamicallyImportedIds: [`${app}/main.ts`, `${app}/server/login.ts`] },
  [`${app}/git-worker.ts`]: { isEntry: true, importedIds: [`${app}/git.ts`] },
  [`${app}/tray.ts`]: {},
  [`${app}/both.ts`]: {},
  [`${app}/home.ts`]: {},
  [`${app}/lock.ts`]: {},
  [`${app}/git.ts`]: {},
  [`${app}/server/layout.ts`]: {},
  [`${app}/server/login.ts`]: { importedIds: [`${app}/server/keeper.ts`] },
  [`${app}/server/keeper.ts`]: {},
  [`${app}/only-through-import.ts`]: {},
}
const chunkOf = launchChunks({ getModuleIds: () => Object.keys(graph), getModuleInfo: (id) => graph[id] ?? null })

describe('launch chunks', () => {
  it('puts what loads with main.ts in one file', () => {
    expect(chunkOf(`${app}/main.ts`)).toBe('main-app')
    expect(chunkOf(`${app}/tray.ts`)).toBe('main-app')
    expect(chunkOf(`${app}/both.ts`)).toBe('main-app')
  })

  it('keeps session code out of it, so it does not run before main.ts has set GUGU_HOME', () => {
    expect(chunkOf(`${app}/sessionpage/emdash-main-bridge.ts`)).toBe('session-app')
    expect(chunkOf(`${app}/home.ts`)).toBe('session-app')
  })

  it('keeps code the server or a worker also loads apart from the app', () => {
    expect(chunkOf(`${app}/lock.ts`)).toBe('shared')
    expect(chunkOf(`${app}/git.ts`)).toBe('shared')
  })

  it('keeps out of the app what the server loads with import(), which would otherwise start main.ts early', () => {
    expect(chunkOf(`${app}/server/keeper.ts`)).toBe('shared')
    expect(chunkOf(`${app}/main.ts`)).toBe('main-app')
  })

  it('leaves the rest where it is', () => {
    expect(chunkOf(`${app}/server/layout.ts`)).toBeUndefined()
    expect(chunkOf(`${app}/only-through-import.ts`)).toBeUndefined()
    expect(chunkOf(`${app}/window-entry.ts`)).toBeUndefined()
  })

  it('knows the entries by Windows paths too', () => {
    const windows = Object.fromEntries(Object.entries(graph).map(([id, info]) => [id.replaceAll('/', '\\'), {
      ...info,
      importedIds: info.importedIds?.map((next) => next.replaceAll('/', '\\')),
      dynamicallyImportedIds: info.dynamicallyImportedIds?.map((next) => next.replaceAll('/', '\\')),
    }]))
    const chunk = launchChunks({ getModuleIds: () => Object.keys(windows), getModuleInfo: (id) => windows[id] ?? null })
    expect(chunk(`${app}/tray.ts`.replaceAll('/', '\\'))).toBe('main-app')
  })
})
