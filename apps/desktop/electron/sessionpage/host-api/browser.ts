// The front door through which the desktop main process (main.ts) reaches the session backend for browser page annotations.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { inspectHtmlPreviewAnnotation } from '../../session/main/core/browser/html-preview-annotation'
