import { readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { createBuiltRendererRootResolver } from '../../../../apps/desktop/electron/rendererRoot'

function registerForTest() {
  const appPath = join(process.cwd(), 'fixture-app')
  const rendererRoot = join(appPath, 'dist')
  const pathExists = vi.fn(() => true)
  const fileResponse = new Response('fixture asset')
  const localFileResponse = vi.fn((_file: string) => fileResponse)
  const handle = vi.fn<(scheme: string, read: (request: { url: string }) => Response) => void>()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/main.ts', import.meta.url), 'utf8')
  const start = source.indexOf('  const builtRendererRoot = createBuiltRendererRootResolver(')
  const end = source.indexOf('  // @@@deeplink-register', start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  const { outputText } = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  runInNewContext(outputText, {
    app: { getAppPath: () => appPath }, __filename: join(appPath, 'dist-electron', 'main.js'),
    createBuiltRendererRootResolver: (input: Parameters<typeof createBuiltRendererRootResolver>[0]) =>
      createBuiltRendererRootResolver({ ...input, pathExists }),
    protocol: { handle }, join, sep, URL, Response, localFileResponse,
  })
  expect(handle).toHaveBeenCalledOnce()
  const [scheme, read] = handle.mock.calls[0]
  expect(scheme).toBe('gugu-app')
  return { read, rendererRoot, pathExists, localFileResponse, fileResponse }
}

describe('packaged renderer protocol', () => {
  it('resolves the root on the first asset read and delegates the decoded path', () => {
    const f = registerForTest()
    expect(f.pathExists).not.toHaveBeenCalled()
    expect(f.read({ url: 'gugu-app://app/assets/main%20window.js' })).toBe(f.fileResponse)
    expect(f.pathExists).toHaveBeenCalledWith(join(f.rendererRoot, 'index.html'))
    expect(f.localFileResponse).toHaveBeenCalledWith(join(f.rendererRoot, 'assets', 'main window.js'))
    f.read({ url: 'gugu-app://app/index.html' })
    expect(f.pathExists).toHaveBeenCalledOnce()
  })

  it('rejects a foreign host and exposes a missing packaged entry when requested', () => {
    const f = registerForTest()
    expect(f.read({ url: 'gugu-app://other/index.html' }).status).toBe(403)
    expect(f.localFileResponse).not.toHaveBeenCalled()
    const empty = registerForTest()
    empty.pathExists.mockReturnValue(false)
    expect(() => empty.read({ url: 'gugu-app://app/index.html' })).toThrow('built renderer entry is missing')
    expect(empty.localFileResponse).not.toHaveBeenCalled()
  })
})
