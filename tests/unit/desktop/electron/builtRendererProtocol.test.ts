import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { createBuiltRendererRootResolver } from '../../../../apps/desktop/electron/rendererRoot'
import { shellContentSecurityPolicy } from '../../../../apps/desktop/electron/shell-csp'

function registerForTest(body = 'fixture asset') {
  const appPath = join(process.cwd(), 'fixture-app')
  const rendererRoot = join(appPath, 'dist')
  const pathExists = vi.fn(() => true)
  const fileResponse = new Response(body, { headers: { 'Content-Type': 'text/html' } })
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
    './shell-csp': { shellContentSecurityPolicy },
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

  it('serves the shell document with a report-only policy that admits its own files and the inline scripts it carries', async () => {
    const html = "<head><script>alert('Hello, world.');</script><!--c--><script>\n  x()\n</script></head><body><script type=\"module\" src=\"/main.js\"></script></body>"
    const f = registerForTest(html)
    const page = await f.read({ url: 'gugu-app://app/index.html' })
    // MDN's worked example for CSP hashes, so the digest is checked against Chromium's rule, not against itself.
    expect(page.headers.get('Content-Security-Policy-Report-Only')).toBe(
      "script-src 'self' 'sha256-qznLcsROx4GACP2dm0UCKCzCG+HiZ1guq6ZZDob/Tng=' " +
      `'sha256-${createHash('sha256').update('\n  x()\n').digest('base64')}'; object-src 'none'; base-uri 'none'`,
    )
    expect(page.headers.has('Content-Security-Policy')).toBe(false)
    await expect(page.text()).resolves.toBe(html)
    const asset = await f.read({ url: 'gugu-app://app/assets/main.js' })
    expect(asset.headers.has('Content-Security-Policy-Report-Only')).toBe(false)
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
