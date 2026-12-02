import type { Protocol } from 'electron'
import { join, sep } from 'node:path'
import { localFileResponse } from './lib/file-response'
import { createBuiltRendererRootResolver } from './rendererRoot'

// Resolve dist on demand (#2795); localFileResponse supplies the MIME type and 404.
export function installBuiltRendererProtocol(
  protocol: Pick<Protocol, 'handle'>, input: Parameters<typeof createBuiltRendererRootResolver>[0],
): void {
  const builtRendererRoot = createBuiltRendererRootResolver(input)
  protocol.handle('gugu-app', (request) => {
    const rendererRoot = builtRendererRoot()
    const { host, pathname } = new URL(request.url)
    const filePath = join(rendererRoot, decodeURIComponent(pathname))
    if (host !== 'app' || !filePath.startsWith(rendererRoot + sep)) return new Response('forbidden', { status: 403 })
    return localFileResponse(filePath)
  })
}
