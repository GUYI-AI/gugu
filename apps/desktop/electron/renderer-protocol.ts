import type { Protocol } from 'electron'
import { join, sep } from 'node:path'
import { localFileResponse } from './lib/file-response'
import { createBuiltRendererRootResolver } from './rendererRoot'

// @@@gugu-app-scheme — serve the built renderer (dist/) over gugu-app://app/…; the local file response on the
// file URL supplies correct Content-Type per extension (module scripts require a JS MIME).
// 路径越界直接 403,找不到的文件由本地文件适配报 404 — fail loud,无兜底页。
// 解析惰性执行:注册不碰磁盘,第一次真有人请求才解析(#2795)。dev 从 VITE_DEV_SERVER_URL
// 取渲染层、永不请求本 scheme,所以不该被生产产物的存在性检查挡住启动。
export function installBuiltRendererProtocol(
  protocol: Pick<Protocol, 'handle'>,
  input: Parameters<typeof createBuiltRendererRootResolver>[0],
): void {
  const builtRendererRoot = createBuiltRendererRootResolver(input)
  protocol.handle('gugu-app', (request) => {
    const rendererRoot = builtRendererRoot()
    const url = new URL(request.url)
    const filePath = join(rendererRoot, decodeURIComponent(url.pathname))
    if (url.host !== 'app' || !filePath.startsWith(rendererRoot + sep)) {
      return new Response('forbidden', { status: 403 })
    }
    return localFileResponse(filePath)
  })
}
