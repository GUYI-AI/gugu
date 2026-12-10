import type { Protocol } from 'electron'
import { join, sep } from 'node:path'
import { localFileResponse } from './lib/file-response'
import { createBuiltRendererRootResolver } from './rendererRoot'
import { shellContentSecurityPolicy } from './shell-csp'

// Resolve dist on demand (#2795); localFileResponse supplies the MIME type and 404.
// @@@gugu-app-scheme Production module scripts depend on the file response's extension-based MIME type.
export function installBuiltRendererProtocol(
  protocol: Pick<Protocol, 'handle'>, input: Parameters<typeof createBuiltRendererRootResolver>[0],
): void {
  const builtRendererRoot = createBuiltRendererRootResolver(input)
  protocol.handle('gugu-app', (request) => {
    const rendererRoot = builtRendererRoot()
    const { host, pathname } = new URL(request.url)
    const filePath = join(rendererRoot, decodeURIComponent(pathname))
    if (host !== 'app' || !filePath.startsWith(rendererRoot + sep)) return new Response('forbidden', { status: 403 })
    const file = localFileResponse(filePath)
    if (pathname !== '/index.html') return file
    return file.then(async response => {
      const html = await response.text()
      const headers = new Headers(response.headers)
      headers.delete('Content-Length')
      headers.set('Document-Policy', 'include-js-call-stacks-in-crash-reports')
      // Report-only until the main log on a beta shows no violations (shell-csp-report.ts); then enforced.
      headers.set('Content-Security-Policy-Report-Only', shellContentSecurityPolicy(html))
      return new Response(html, { status: response.status, statusText: response.statusText, headers })
    })
  })
}
