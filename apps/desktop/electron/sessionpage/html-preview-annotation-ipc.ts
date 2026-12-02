import { inspectHtmlPreviewAnnotation } from './host-api/browser'
import { ipcMain } from 'electron'
import { HTML_PREVIEW_ANNOTATION_CHANNEL, type HtmlPreviewAnnotationRequest } from '../../src/session/shared/preview/html-preview-annotation'

export function registerHtmlPreviewAnnotationIpc(): void {
  ipcMain.handle(HTML_PREVIEW_ANNOTATION_CHANNEL, (event, args: HtmlPreviewAnnotationRequest) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error('HTML preview requires the host window')
    return inspectHtmlPreviewAnnotation(args, event.sender.id)
  })
}
