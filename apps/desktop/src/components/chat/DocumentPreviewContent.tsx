import { LoadingIndicator } from '@/lib/loading/LoadingIndicator'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePinchZoom } from '../../hooks/usePinchZoom'
import { Button } from '../ui/Button'
import type { DocumentPreviewKind } from './documentPreview'
import type { FilePlace } from '@gugu/core/shared/ui/guguLink'
import {
  DOCUMENT_MAX_ZOOM,
  DOCUMENT_MIN_ZOOM,
  pinchZoom
} from '@/session/shared/preview/pinch-zoom'
import { routeDocumentLinkClick, stripUnsafeDocumentLinks, toExternalUrl } from '@/session/shared/preview/preview-link-script'
import { HtmlPreviewFrame } from '../preview/HtmlPreviewFrame'
import { registerHtmlPreview } from '../preview/html-preview-registration'
import type { HtmlPreviewAnnotationContext } from '../preview/use-html-preview-annotations'
import type { HtmlPreviewRegistration } from '../preview/HtmlPreviewFrame'
import { truncateSheetXml } from './xlsxPreviewLimits'
import './documentPreview.css'
import { PdfPreview } from './PdfPreview'
import { useFileZoom } from '../preview/file-content-zoom'

interface DocumentPreviewContentProps {
  kind: DocumentPreviewKind
  content: string | ArrayBuffer | null
  title: string
  /**
   * 交给系统里的 Office / 默认程序打开这个文件。给了,表格太大只显示了一部分时,提示条上就带这个按钮(#7191)。
   */
  onOpenExternally?: () => void
  /** How an HTML document is given an address: with the files beside it in its chat's folder, or (absent) on its own. */
  registerHtml?: (documentHtml: string) => Promise<HtmlPreviewRegistration>
  /** The place a link named: a PDF opens at `page=N`, an HTML page at the element a bare `#id` names. */
  at?: FilePlace
  htmlAnnotation?: HtmlPreviewAnnotationContext
}

type ZipLimits = { maxEntries: number; maxEntryUncompressedBytes: number; maxTotalUncompressedBytes: number }

const DOCX_ZIP_LIMITS: ZipLimits = {
  maxEntries: 4_000,
  maxEntryUncompressedBytes: 32 * 1024 * 1024,
  maxTotalUncompressedBytes: 256 * 1024 * 1024,
}

/**
 * xlsx 一张大表的 XML 解压后动辄几十 MB(本机样本:50 万格 ≈ 11 MB),docx 那份 32 MB 的单项上限会把
 * 「先显示前面一部分」的大表整个挡掉 —— 单项放到与 `@silurus/ooxml` 自己的默认预算一致(128 MiB)。
 */
const XLSX_ZIP_LIMITS: ZipLimits = { ...DOCX_ZIP_LIMITS, maxEntryUncompressedBytes: 128 * 1024 * 1024 }

type ZipEntryMetrics = { dir: boolean; _data?: { uncompressedSize?: number } }

/** 解压之前先按目录里声明的大小核一遍(防压缩炸弹);过了才把归档交出去。 */
async function loadSafeOfficeArchive(data: ArrayBuffer, errorMessage: string, limits: ZipLimits = DOCX_ZIP_LIMITS) {
  const { default: JSZip } = await import('jszip')
  const archive = await JSZip.loadAsync(data)
  const entries = Object.values(archive.files) as ZipEntryMetrics[]
  if (entries.length > limits.maxEntries) throw new Error(errorMessage)
  let totalBytes = 0
  for (const entry of entries) {
    if (entry.dir) continue
    const entryBytes = entry._data?.uncompressedSize ?? 0
    if (entryBytes > limits.maxEntryUncompressedBytes) throw new Error(errorMessage)
    totalBytes += entryBytes
    if (totalBytes > limits.maxTotalUncompressedBytes) throw new Error(errorMessage)
  }
  return archive
}

/**
 * 超过上限的工作表只留前面放得下的整行(见 `xlsxPreviewLimits.ts` 为什么必须在交给库之前做)。
 * 没有一张超的就原样返回同一份字节,不重新打包。
 */
async function fitLargeSheets(data: ArrayBuffer, errorMessage: string): Promise<{ data: ArrayBuffer; truncated: boolean }> {
  const archive = await loadSafeOfficeArchive(data, errorMessage, XLSX_ZIP_LIMITS)
  let truncated = false
  for (const path of Object.keys(archive.files)) {
    if (!/^xl\/worksheets\/[^/]+\.xml$/i.test(path)) continue
    const entry = archive.file(path)
    if (!entry) continue
    const sheet = truncateSheetXml(await entry.async('string'))
    if (!sheet.truncated) continue
    archive.file(path, sheet.xml)
    truncated = true
  }
  if (!truncated) return { data, truncated }
  return { data: await archive.generateAsync({ type: 'arraybuffer', compression: 'STORE' }), truncated }
}

function openHtmlLink(href: string) {
  const externalUrl = toExternalUrl(href)
  if (externalUrl) window.open(externalUrl)
  return !!externalUrl
}

export function DocumentPreviewContent({ kind, content, title, onOpenExternally, registerHtml = registerHtmlPreview, at, htmlAnnotation }: DocumentPreviewContentProps) {
  // A new object per link clicked, so the same anchor clicked again scrolls again.
  const anchor = useMemo(() => { const id = at && Object.keys(at).find((key) => at[key] === ''); return id ? { id } : undefined }, [at])
  if (kind === 'html' && typeof content === 'string') return <HtmlPreviewFrame fileName={title} rawContent={content} register={registerHtml} onLink={openHtmlLink} anchor={anchor} annotation={htmlAnnotation} />
  if (typeof content === 'string') return null
  if (!content) return null
  if (kind === 'docx') return <DocxPreview data={content} onOpenExternally={onOpenExternally} />
  if (kind === 'pdf') return <PdfPreview data={content} at={at} />
  if (kind === 'pptx') return <PptxPreview data={content} onOpenExternally={onOpenExternally} />
  if (kind === 'xlsx') return <XlsxPreview data={content} onOpenExternally={onOpenExternally} />
  return null
}

function PreviewStatus({ children, error = false }: { children: React.ReactNode; error?: boolean }) {
  return <div className={error ? 'document-preview-status document-preview-status-error' : 'document-preview-status'}>{children}</div>
}

/** 渲染失败:说清原因,并给下一步(交给 Office / 默认程序)—— ❌ 只留一句报错的死路(#7191)。 */
function PreviewFailure({ message, onOpenExternally }: { message: string; onOpenExternally?: () => void }) {
  const { t } = useTranslation('messaging')
  return (
    <PreviewStatus error>
      <span>{message}</span>
      {onOpenExternally ? <Button variant="secondary" size="sm" onClick={onOpenExternally}>{t('chatArea.filePreview.openInOffice')}</Button> : null}
    </PreviewStatus>
  )
}

function DocxPreview({ data, onOpenExternally }: { data: ArrayBuffer; onOpenExternally?: () => void }) {
  const { t } = useTranslation('messaging')
  const rootRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const styleRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string>()
  // Reading zoom, the same as every readable view: keys, the ⋯ menu, a pinch — remembered for Word documents.
  const { zoom, setZoom } = useFileZoom('docx', rootRef)
  usePinchZoom(rootRef, (deltaY) => setZoom((value) => pinchZoom(value, deltaY, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM)))
  // The body is docx-preview's own rendering target; its zoom is set where it is filled, not as a JSX style.
  useEffect(() => { if (bodyRef.current) bodyRef.current.style.zoom = String(zoom) }, [zoom])

  useEffect(() => {
    let active = true
    const body = bodyRef.current
    const styles = styleRef.current
    if (!body || !styles) return
    body.replaceChildren()
    styles.replaceChildren()
    setError(undefined)

    void Promise.all([loadSafeOfficeArchive(data, t('chatArea.filePreview.previewLimits')), import('docx-preview')])
      .then(([, { renderAsync }]) => renderAsync(data.slice(0), body, styles, {
        breakPages: true,
        ignoreHeight: true,
        ignoreLastRenderedPageBreak: false,
        ignoreWidth: true,
        inWrapper: true,
        renderAltChunks: false,
        useBase64URL: true,
      }))
      // docx-preview writes the document's `<a href>` straight into this shell node with no scheme check: a
      // `javascript:` hyperlink would run in the renderer (#2452). Drop every href but http(s)/mailto once rendered.
      .then(() => { if (active) stripUnsafeDocumentLinks(body) })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : t('chatArea.filePreview.renderFailed'))
      })

    return () => {
      active = false
      body.replaceChildren()
      styles.replaceChildren()
    }
  }, [data, t])

  return (
    <div ref={rootRef} className="document-preview-office" data-testid="docx-preview">
      <div ref={styleRef} />
      {error ? <PreviewFailure message={error} onOpenExternally={onOpenExternally} /> : null}
      {/* A hyperlink in the shell DOM would otherwise navigate the whole window away; the host opens it instead (#2452). */}
      <div ref={bodyRef} className="document-preview-docx-body" onClick={(event) => routeDocumentLinkClick(event.nativeEvent, openHtmlLink)} />
    </div>
  )
}

function PptxPreview({ data, onOpenExternally }: { data: ArrayBuffer; onOpenExternally?: () => void }) {
  const { t } = useTranslation('messaging')
  const containerRef = useRef<HTMLDivElement>(null)
  const [rendering, setRendering] = useState(true)
  const [error, setError] = useState<string>()

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const controller = new AbortController()
    let viewer: import('@aiden0z/pptx-renderer').PptxViewer | undefined
    setRendering(true)
    setError(undefined)
    container.replaceChildren()
    void import('@aiden0z/pptx-renderer/browser')
      .then(({ PptxViewer, RECOMMENDED_ZIP_LIMITS }) => PptxViewer.open(data.slice(0), container, {
        fitMode: 'contain',
        lazyMedia: true,
        lazySlides: true,
        listOptions: { batchSize: 3, initialSlides: 3, windowed: true },
        pdfjs: false,
        renderMode: 'list',
        scrollContainer: container,
        signal: controller.signal,
        zipLimits: RECOMMENDED_ZIP_LIMITS,
      }))
      .then((loaded) => {
        if (controller.signal.aborted) {
          loaded.destroy()
          return
        }
        viewer = loaded
        setRendering(false)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRendering(false)
          setError(cause instanceof Error ? cause.message : t('chatArea.filePreview.renderFailed'))
        }
      })
    return () => {
      controller.abort()
      viewer?.destroy()
      container.replaceChildren()
    }
  }, [data, t])

  return (
    <div className="document-preview-pptx-shell">
      {rendering ? <PreviewStatus><LoadingIndicator size="inline" />{t('chatArea.filePreview.rendering')}</PreviewStatus> : null}
      {error ? <PreviewFailure message={error} onOpenExternally={onOpenExternally} /> : null}
      <div ref={containerRef} className="document-preview-pptx" />
    </div>
  )
}

/**
 * #7191 Excel 预览:`@silurus/ooxml`(MIT)。owner 2026-10-15 选它:本机同一份样表(合并单元格、填充色、
 * ¥ / % / 中文日期格式、公式结果、冻结表头、图表、中文)对比几个开源库,它全对,默认不联网,本身只读。
 * 表格太大时只显示前面一部分,并在顶上明说、给出「用 Office 打开」(owner 同日:「超出的部分显示不全,
 * 建议 Office 软件打开就好了,这样可以预览」)。
 */
function XlsxPreview({ data, onOpenExternally }: { data: ArrayBuffer; onOpenExternally?: () => void }) {
  const { t } = useTranslation('messaging')
  const containerRef = useRef<HTMLDivElement>(null)
  const [rendering, setRendering] = useState(true)
  const [error, setError] = useState<string>()
  const [truncated, setTruncated] = useState(false)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    let active = true
    let viewer: import('@silurus/ooxml/xlsx').XlsxViewer | undefined
    setRendering(true)
    setError(undefined)
    setTruncated(false)
    container.replaceChildren()
    void (async () => {
      const prepared = await fitLargeSheets(data, t('chatArea.filePreview.previewLimits'))
      const { XlsxViewer } = await import('@silurus/ooxml/xlsx')
      if (!active) return
      // cjkFallback 'sc':中文缺字时按简体中文挑字体。`useGoogleFonts` 保持默认关 —— 开了会去请求 fonts.googleapis.com。
      viewer = new XlsxViewer(container, { cjkFallback: 'sc' })
      await viewer.load(prepared.data)
      if (!active) return
      setTruncated(prepared.truncated)
      setRendering(false)
    })().catch((cause: unknown) => {
      if (!active) return
      setRendering(false)
      setError(cause instanceof Error ? cause.message : t('chatArea.filePreview.renderFailed'))
    })
    return () => {
      active = false
      viewer?.destroy()
      container.replaceChildren()
    }
  }, [data, t])

  return (
    <div className="document-preview-xlsx-shell" data-testid="xlsx-preview">
      {truncated ? (
        <div className="document-preview-notice" role="status" data-testid="xlsx-preview-truncated">
          <span>{t('chatArea.filePreview.sheetTruncated')}</span>
          {onOpenExternally ? (
            <Button variant="secondary" size="sm" onClick={onOpenExternally}>{t('chatArea.filePreview.openInOffice')}</Button>
          ) : null}
        </div>
      ) : null}
      {rendering ? <PreviewStatus><LoadingIndicator size="inline" />{t('chatArea.filePreview.rendering')}</PreviewStatus> : null}
      {error ? <PreviewFailure message={error} onOpenExternally={onOpenExternally} /> : null}
      <div ref={containerRef} className="document-preview-xlsx" />
    </div>
  )
}
