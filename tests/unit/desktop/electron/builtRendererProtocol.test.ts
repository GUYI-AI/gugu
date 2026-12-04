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
  const fileResponse = new Response('fixture asset', { headers: { 'Content-Type': 'text/html' } })
  const fetchFile = Promise.resolve(fileResponse)
  const localFileResponse = vi.fn((_file: string) => fetchFile)
  const handle = vi.fn<(scheme: string, read: (request: { url: string }) => Response | Promise<Response>) => void>()
  const source = readFileSync(new URL('../../../../apps/desktop/electron/renderer-protocol.ts', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const imports: Record<string, unknown> = {
    'node:path': { join, sep },
    './rendererRoot': { createBuiltRendererRootResolver },
    './lib/file-response': { localFileResponse },
  }
  const exports = {} as { installBuiltRendererProtocol: (protocol: { handle: typeof handle }, input: Parameters<typeof createBuiltRendererRootResolver>[0]) => void }
  runInNewContext(outputText, {
    exports, require: (id: string) => imports[id], URL, Response, Headers,
  })
  exports.installBuiltRendererProtocol({ handle }, { appPath, mainEntryPath: join(appPath, 'dist-electron', 'main.js'), pathExists })
  expect(handle).toHaveBeenCalledOnce()
  const [scheme, read] = handle.mock.calls[0]
  expect(scheme).toBe('gugu-app')
  return { read, rendererRoot, pathExists, localFileResponse, fetchFile }
}

describe('packaged renderer protocol', () => {
  it('resolves the root on the first asset read and delegates the decoded path', async () => {
    const f = registerForTest()
    expect(f.pathExists).not.toHaveBeenCalled()
    expect(f.read({ url: 'gugu-app://app/assets/main%20window.js' })).toBe(f.fetchFile)
    expect(f.pathExists).toHaveBeenCalledWith(join(f.rendererRoot, 'index.html'))
    expect(f.localFileResponse).toHaveBeenCalledWith(join(f.rendererRoot, 'assets', 'main window.js'))
    await f.read({ url: 'gugu-app://app/index.html' })
    expect(f.pathExists).toHaveBeenCalledOnce()
  })

  it('opts the main document into stack collection without changing its body or content type', async () => {
    const f = registerForTest()
    const asset = await f.read({ url: 'gugu-app://app/assets/main.js' })
    expect(asset.headers.has('Document-Policy')).toBe(false)
    const page = await f.read({ url: 'gugu-app://app/index.html' })
    expect(page.headers.get('Document-Policy')).toBe('include-js-call-stacks-in-crash-reports')
    expect(page.headers.get('Content-Type')).toBe('text/html')
    await expect(page.text()).resolves.toBe('fixture asset')
  })

  it('rejects a foreign host and exposes a missing packaged entry when requested', async () => {
    const f = registerForTest()
    expect((await f.read({ url: 'gugu-app://other/index.html' })).status).toBe(403)
    expect(f.localFileResponse).not.toHaveBeenCalled()
    const empty = registerForTest()
    empty.pathExists.mockReturnValue(false)
    expect(() => empty.read({ url: 'gugu-app://app/index.html' })).toThrow('built renderer entry is missing')
    expect(empty.localFileResponse).not.toHaveBeenCalled()
  })
})
