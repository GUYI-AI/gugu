import { handleIpc } from '@gugu/core/shared/ipcError'
import { inspectHtmlPreviewAnnotation } from './host-api/browser'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { HtmlPreviewAnnotationRequest } from '../../src/session/shared/preview/html-preview-annotation'

export function handleHtmlPreviewAnnotation(event: IpcMainInvokeEvent, args: HtmlPreviewAnnotationRequest) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error('HTML preview requires the host window')
  return inspectHtmlPreviewAnnotation(args, event.sender.id)
}

export function registerHtmlPreviewAnnotationIpc(): void { handleIpc(ipcMain, 'gugu:html-preview-annotation', handleHtmlPreviewAnnotation) }
