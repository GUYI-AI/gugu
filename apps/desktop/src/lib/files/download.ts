import { currentInteractionPolicy } from '@/lib/interactionPolicy'
// 所有「保存」都走这里:先取 blob,再交给宿主的 saveFile(桌面是主进程的保存框,网页是浏览器下载,手机是相册或系统的「保存到…」)。
import { platform } from '../../platform'

export async function fetchBlob(url: string): Promise<Blob> {
  // 不带 credentials:storage 响应 Access-Control-Allow-Origin: * 与 include 模式按规范互斥
  const resp = await fetch(url)
  if (!resp.ok) throw new Error(`fetch ${resp.status}`)
  return resp.blob()
}

export function downloadBlob(blob: Blob, filename: string, signal?: AbortSignal, handedOver?: () => void): Promise<{ saved: boolean; announced?: boolean }> {
  if (currentInteractionPolicy()?.refuseDownload?.()) return Promise.resolve({ saved:false })
  return platform.saveFile(blob, filename, signal, handedOver)
}
