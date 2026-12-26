import { messageForUser } from '@/lib/userFacingError';
import { COPY_CONFIRMATION_MS } from '@gugu/session-shared/copy-confirmation'
import { useEffect, useRef, useState, useCallback, type ReactNode } from 'react'
import { createSharePosterCanvas, copyPosterToClipboard, downloadPoster } from './sharePosterCanvas'
import { Sheet } from './ui/Sheet'
import { useTranslation } from 'react-i18next'
import { rendererLogger } from '@/lib/log'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { useQrCode } from '../lib/qrCode'
import { i18n } from '../i18n'
import { brand, inLanguage } from '../lib/brand'
import { useToast } from './toastContext'

// @@@share-poster (#903): sharePosterCanvas composes the QR code and branding for copy/download.

export interface SharePosterDialogProps {
  /** Primary heading drawn on the poster (e.g. group name or agent name) */
  title: string
  /** Secondary line below title (e.g. "agent · 咕咕") */
  subtitle: string
  /** Value encoded into the QR code (invite URL / gugu:// deep link) */
  qrValue: string
  // @@@445 群分享:成员头像(已解析 URL/dataURL 或显式 null 空槽)→ 走群布局;没有成员槽位才走名片布局。
  memberAvatarUrls?: Array<string | null>
  /** 群总成员数(「+N」溢出计数用;memberAvatarUrls 已截 ≤9)。 */
  totalMemberCount?: number
  /** QR 下方小字(群分享传「扫码加入群聊」)。 */
  qrCaption?: string
  /** 底部邀请 CTA 文案。 */
  ctaText?: string
  posterVariant?: 'contact'
  heading?: string
  headerContent?: ReactNode
  previewContent?: ReactNode
  onClose: () => void
}

export function SharePosterDialog({ title, subtitle, qrValue, memberAvatarUrls, totalMemberCount, qrCaption, ctaText, posterVariant, heading, headerContent, previewContent, onClose }: SharePosterDialogProps) {
  const { t } = useTranslation('contacts')
  const { toast } = useToast()
  const qr = useQrCode(qrValue || null, 280)
  const qrDataUrl = qr.state === 'value' ? qr.value : null
  const [posterDataUrl, setPosterDataUrl] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)
  const posterCanvasRef = useRef<HTMLCanvasElement | null>(null)

  // @@@445 数组 prop 转稳定 key 当 effect 依赖,避免每次渲染新引用触发重画。
  // 用 JSON.stringify(非 join('|')):URL 含字面 '|' 时 split round-trip 会损坏。直接把数组传给 canvas。
  const memberKey = JSON.stringify(memberAvatarUrls ?? [])

  useEffect(() => {
    if (!qrDataUrl) return
    let cancelled = false
    setGenerating(true)
    setGenError(null)
    // The effect depends on this primitive key, not on a new members array on every render.
    const members = JSON.parse(memberKey) as Array<string | null>
    const name = inLanguage(brand().name, i18n.language)
    createSharePosterCanvas({
      title,
      subtitle,
      qrDataUrl,
      memberAvatarUrls: members.length ? members : undefined,
      totalMemberCount,
      qrCaption: qrCaption ?? t('sharing.scanToJoinGugu', { name }),
      ctaText: ctaText ?? t('sharing.connectCta', { name }),
      variant: posterVariant,
    })
      .then((canvas) => {
        if (cancelled) return
        posterCanvasRef.current = canvas
        setPosterDataUrl(canvas.toDataURL('image/png'))
      })
      .catch((err) => {
        // @@@445 Tell the user when generation fails. A blank poster otherwise looks like a successful export.
        console.error('[SharePosterDialog] poster gen error', err)
        if (!cancelled) setGenError(messageForUser(err))
      })
      .finally(() => { if (!cancelled) setGenerating(false) })
    return () => { cancelled = true }
  }, [qrDataUrl, title, subtitle, memberKey, totalMemberCount, qrCaption, ctaText, posterVariant, t])

  const [copyState, setCopyState] = useState<string | null>(null)
  const [downloadDone, setDownloadDone] = useState(false)

  const handleCopy = useCallback(async () => {
    const canvas = posterCanvasRef.current
    if (!canvas) return
    setCopyState('copying')
    try {
      await copyPosterToClipboard(canvas)
      setCopyState('copied')
      setTimeout(() => setCopyState(null), COPY_CONFIRMATION_MS)
    } catch (error) {
      const reason = String((error as Error)?.message ?? error)
      rendererLogger('clipboard').error({ error: reason }, 'copy poster failed')
      setCopyState(safeFailureLine(reason))
    }
  }, [posterCanvasRef])

  const handleDownload = useCallback(async () => {
    const canvas = posterCanvasRef.current
    if (!canvas) return
    try {
      if (!(await downloadPoster(canvas, 'gugu-share.png')).saved) return
      setDownloadDone(true)
      setTimeout(() => setDownloadDone(false), 2000)
    } catch (error) {
      rendererLogger('chat/file-open').error({ error }, 'poster save failed')
      toast(messageForUser(error), 'error')
    }
  }, [posterCanvasRef, toast])

  const copyLabel = copyState === 'copying' ? t('sharing.copying')
    : copyState === 'copied' ? t('sharing.copied')
    : copyState ?? t('sharing.copyImage')
  const copyDisabled = !posterDataUrl || copyState === 'copying'

  return (
    <Sheet
      onClose={onClose}
      desktopWidth="min(400px, 100%)"
      desktopMaxHeight="calc(100dvh - 32px)"
      ariaLabel={heading ?? t('sharing.posterTitle')}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          flex: 1,
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '14px 16px',
            borderBottom: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 'var(--font-title)', fontWeight: 600, color: 'var(--fg)' }}>
            {heading ?? t('sharing.posterTitle')}
          </span>
          <button
            onClick={onClose}
            aria-label={t('sharing.closePoster')}
            // @@@2322 Keep the shared ghost button's hover and press feedback.
            className="gg-ghost"
            data-tone="strong"
            style={{
              fontSize: 18,
              lineHeight: 1,
              padding: '0 4px',
            }}
          >
            ×
          </button>
        </div>

        {headerContent}
        {previewContent ?? renderPreview()}
      </div>
    </Sheet>
  )

  function renderPreview() {
    return <>
      {/* Poster preview */}
      <div
        style={{
          flex: 1,
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: '20px 20px 8px',
          gap: 12,
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 360,
            aspectRatio: posterVariant === 'contact' ? '360 / 376' : '3 / 4',
            background: 'var(--card)',
            borderRadius: 'var(--radius-xl)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          {genError || qr.state === 'error' ? (
            <span style={{ fontSize: 'var(--font-body)', color: 'var(--danger-fg)', textAlign: 'center', padding: '0 16px' }}>
              {genError ?? (qr.state === 'error' ? messageForUser(qr.error) : null)}
            </span>
          ) : generating || !posterDataUrl ? (
            <span style={{ fontSize: 'var(--font-body)', color: 'var(--text-secondary)' }}>
              {generating ? t('sharing.generatingPoster') : t('sharing.generatingQr')}
            </span>
          ) : (
            <img
              src={posterDataUrl}
              alt={t('sharing.posterTitle')}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          )}
        </div>

      </div>

      {/* Footer actions */}
      <div
        style={{
          padding: '12px 16px 16px',
          borderTop: '1px solid var(--border-color)',
          display: 'flex',
          gap: 8,
          flexShrink: 0,
        }}
      >
        <button
          onClick={handleCopy}
          disabled={copyDisabled}
          style={{
            flex: 1,
            height: 36,
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius-control)',
            background: copyState === 'copied' ? 'var(--bg-accent-soft)' : 'var(--card)',
            color: copyState === 'copied' ? 'var(--primary)' : 'var(--fg)',
            fontSize: 'var(--font-body)',
            fontWeight: 500,
            cursor: copyDisabled ? 'default' : 'pointer',
            transition: 'background var(--transition-fast)',
          }}
        >
          {copyLabel}
        </button>
        <button
          onClick={handleDownload}
          disabled={!posterDataUrl}
          style={{
            flex: 1,
            height: 36,
            border: 'none',
            borderRadius: 'var(--radius-control)',
            // Completed downloads use the semantic success color.
            // 2026-09-22 design.md：已下载是完成态，用 --ok；旧硬编码橙与公开落地页是同一个第二 accent（A-06）。
            background: downloadDone ? 'var(--ok)' : 'var(--primary)',
            color: downloadDone ? 'var(--color-white)' : 'var(--primary-fg)',
            fontSize: 'var(--font-body)',
            fontWeight: 500,
            cursor: posterDataUrl ? 'pointer' : 'default',
            transition: 'background var(--transition-fast)',
          }}
        >
          {downloadDone ? t('sharing.downloaded') : t('sharing.downloadImage')}
        </button>
      </div>
    </>
  }
}
