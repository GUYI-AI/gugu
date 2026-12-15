import type { AttachmentMeta } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage, normalizeMimeType } from '@gugu/core/shared/imageMime.mjs'

export type DocumentPreviewKind = 'image' | 'text' | 'markdown' | 'html' | 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'video' | 'audio' | 'unsupported'

const TEXT_EXTENSIONS = new Set(['css', 'js', 'jsx', 'json', 'md', 'mdx', 'toml', 'ts', 'tsx', 'txt', 'xml', 'yaml', 'yml', 'csv'])

export function classifyDocumentPreview(file: Pick<AttachmentMeta, 'fileName' | 'mimeType'>): DocumentPreviewKind {
  if (isRenderableImage(file.fileName, file.mimeType)) return 'image'
  const mime = normalizeMimeType(file.mimeType)
  const dot = file.fileName.lastIndexOf('.')
  const extension = dot < 0 ? '' : file.fileName.slice(dot + 1).toLowerCase()
  if (mime === 'application/pdf' || extension === 'pdf') return 'pdf'
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || extension === 'docx') return 'docx'
  if (mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' || extension === 'pptx') return 'pptx'
  // #7191 Excel:`@silurus/ooxml` 渲染(带宏的 .xlsm 同是 OOXML 表格,一并认;老的二进制 .xls 不认,照旧交给系统应用)。
  if (['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel.sheet.macroenabled.12'].includes(mime) || ['xlsx', 'xlsm'].includes(extension)) return 'xlsx'
  if (mime === 'text/markdown' || ['md', 'mdx'].includes(extension)) return 'markdown'
  if (mime === 'text/html' || ['html', 'htm'].includes(extension)) return 'html'
  if (/^text\/|json|javascript|xml|yaml|toml|csv/.test(mime) || TEXT_EXTENSIONS.has(extension)) return 'text'
  const matches = (type: RegExp, suffix: RegExp) => type.test(mime) || suffix.test(extension)
  if (matches(/^video\/(mp4|webm|quicktime)$/, /^(mp4|m4v|mov|webm)$/)) return 'video' // 三个宿主都能直接播的容器;avi、mkv 照旧交给系统应用
  if (matches(/^audio\/(mpeg|mp3|mp4|x-m4a|m4a|wav|x-wav|wave|vnd\.wave|ogg)$/, /^(mp3|m4a|wav|ogg)$/)) return 'audio'
  return 'unsupported'
}

/** The largest file of a type with no preview that is read to see whether it is text; a larger one is not read (shown as unsupported). */
export const UNKNOWN_TEXT_MAX_BYTES = 1024 * 1024

/** A file of a type with no preview, shown as read-only text when its bytes are text: strict UTF-8 with no NUL. Null: not text. */
export function unknownFileText(bytes: ArrayBuffer): string | null {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return null }
  return text.includes('\u0000') ? null : text
}
