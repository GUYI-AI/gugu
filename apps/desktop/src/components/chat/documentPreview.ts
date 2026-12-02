import type { AttachmentMeta } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'

export type DocumentPreviewKind = 'image' | 'text' | 'markdown' | 'html' | 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'video' | 'unsupported'

const TEXT_EXTENSIONS = new Set(['css', 'js', 'jsx', 'json', 'md', 'mdx', 'toml', 'ts', 'tsx', 'txt', 'xml', 'yaml', 'yml', 'csv'])

export function classifyDocumentPreview(file: Pick<AttachmentMeta, 'fileName' | 'mimeType'>): DocumentPreviewKind {
  if (isRenderableImage(file.fileName, file.mimeType)) return 'image'
  const mime = file.mimeType.toLowerCase().split(';', 1)[0].trim()
  const extension = file.fileName.toLowerCase().split('.').pop() ?? ''

  if (mime === 'application/pdf' || extension === 'pdf') return 'pdf'
  const office = classifyOfficePreview(mime, extension)
  if (office) return office
  if (mime === 'text/markdown' || extension === 'md' || extension === 'mdx') return 'markdown'
  if (mime === 'text/html' || extension === 'html' || extension === 'htm') return 'html'
  if (mime.startsWith('text/') || /json|javascript|xml|yaml|toml|csv/.test(mime) || TEXT_EXTENSIONS.has(extension)) return 'text'
  if (/^video\/(mp4|webm|quicktime)$/.test(mime) || /^(mp4|m4v|mov|webm)$/.test(extension)) return 'video' // 三个宿主都能直接播的容器;avi、mkv 照旧交给系统应用
  return 'unsupported'
}

function classifyOfficePreview(mime: string, extension: string): 'docx' | 'pptx' | 'xlsx' | null {
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || extension === 'docx') return 'docx'
  if (mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' || extension === 'pptx') return 'pptx'
  // #7191 Excel:`@silurus/ooxml` 渲染(带宏的 .xlsm 同是 OOXML 表格,一并认;老的二进制 .xls 不认,照旧交给系统应用)。
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' || mime === 'application/vnd.ms-excel.sheet.macroenabled.12' || extension === 'xlsx' || extension === 'xlsm') return 'xlsx'
  return null
}

/** The largest file of a type with no preview that is read to see whether it is text; a larger one is not read (shown as unsupported). */
export const UNKNOWN_TEXT_MAX_BYTES = 1024 * 1024

/** A file of a type with no preview, shown as read-only text when its bytes are text: strict UTF-8 with no NUL. Null: not text. */
export function unknownFileText(bytes: ArrayBuffer): string | null {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
  return text.includes('\u0000') ? null : text
}
