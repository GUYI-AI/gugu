import type { Protocol } from 'electron'
import { join, sep } from 'node:path'
import { localFileResponse } from './lib/file-response'
import { createBuiltRendererRootResolver } from './rendererRoot'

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
    return file.then(response => {
      const headers = new Headers(response.headers)
      headers.set('Document-Policy', 'include-js-call-stacks-in-crash-reports')
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
    })
  })
}
