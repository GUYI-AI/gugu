import { useSupport } from '@/features/support/supportContext'
import { messageForUser } from '@/lib/userFacingError'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../store/auth'
import { useToast } from './toastContext'
import { Sheet } from './ui/Sheet'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Illustration } from './ui/Illustration'
import { Switch } from './ui/Switch'
import { useMobileShell } from '../hooks/useMobileShell'
import { PhoneBottomSheetHeader } from '../mobile/PhoneBottomSheetHeader'
import { Plus, X } from '@/lib/icons'
import { platform } from '../platform'
import { appVersion } from '../lib/appVersion'
import { useReplica } from '../lib/replica'
import { Unknown } from './ui/Unknown'
import { formatBytes } from '../session/renderer/utils/formatBytes'
import { openImageFromThumb } from '../lib/imageViewer'
import type { FeedbackAttachments, FeedbackContext } from '../../shared/feedback-attachments'
import {
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_SCREENSHOT_MAX_COUNT,
  validateFeedbackDraft,
  validateFeedbackScreenshot,
  submitFeedbackWithScreenshots,
  collectFeedbackDiagnostics,
  type FeedbackValidationCode,
} from '../lib/feedback'
import {
  loadFeedbackDraft,
  saveFeedbackDraft,
  clearFeedbackDraft,
  isFeedbackDraftEmpty,
  fileToDataUrl,
  dataUrlToFile,
  type FeedbackDraftImage,
} from '../lib/feedbackDraft'

// 草稿文字和附件仅存本地，提交才上传。自动截取的窗口图可移除，也不进入草稿。
// @@@2062 Do not upload a feedback draft. Keep pasted or selected images in local draft storage; upload to the private bucket only on submit.
const WINDOW_SHOT = 'window'
function feedbackFieldPresentation(mobile: boolean): {
  addSize: React.CSSProperties; description: React.CSSProperties; counter: React.CSSProperties; titleSize: string | undefined;
  labelType: React.CSSProperties; requiredColor: string
} {
  return {
    addSize: mobile ? {} : { width: 64, height: 64, border: '1.5px dashed var(--border-strong)' },
    description: mobile ? {} : { minHeight: 88, resize: 'vertical', padding: '9px 11px 22px', border: '1px solid var(--border-strong)' },
    counter: mobile ? {} : { position: 'absolute', right: 10, bottom: 8 },
    titleSize: mobile ? undefined : 'var(--font-title)',
    labelType: mobile ? {} : { fontSize: 'var(--font-body)', fontWeight: 600 },
    requiredColor: mobile ? 'color-mix(in srgb, color-mix(in srgb, var(--danger-fg) 82%, var(--danger)) 90%, var(--bg))' : 'var(--danger)',
  }
}

function FeedbackActions({ mobile, submitting, onCancel, onSubmit }: {
  mobile: boolean
  submitting: boolean
  onCancel: () => void
  onSubmit: () => void
}) {
  const { t } = useTranslation('settings')
  return (
    <div className={mobile ? "gg-feedback-actions mt-3 flex-col items-stretch" : undefined} style={{ display: 'flex', justifyContent: 'flex-end', gap: mobile ? undefined : 8, marginTop: mobile ? undefined : 20 }}>
      <Button
        variant={mobile ? 'ghost' : 'secondary'}
        size={mobile ? 'lg' : 'md'}
        className="gg-feedback-cancel"
        onClick={onCancel}
      >
        {t('feedback.cancel')}
      </Button>
      <Button
        variant="primary"
        size={mobile ? 'lg' : 'md'}
        className={mobile ? "gg-feedback-submit rounded-full" : undefined}
        onClick={onSubmit}
        disabled={submitting}
      >
        {submitting ? t('feedback.submitting') : t('feedback.submit')}
      </Button>
    </div>
  )
}

export function FeedbackModal({ context, attachments, onClose }: {
  context: FeedbackContext
  /** null: this host gathers none (web, phone). 'failed': gathering failed (logged), said in the form. */
  attachments: FeedbackAttachments | 'failed' | null
  onClose: () => void
}) {
  const mobile = useMobileShell()
  const fields = feedbackFieldPresentation(mobile)
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const support = useSupport()
  const { toast } = useToast()

  const [content, setContent] = useState('')
  const gathered = attachments === 'failed' ? null : attachments
  const [shots, setShots] = useState<FeedbackDraftImage[]>(() =>
    gathered?.screenshot ? [{ id: WINDOW_SHOT, dataUrl: gathered.screenshot, name: 'window.jpg' }] : [])
  const [submitting, setSubmitting] = useState(false)
  const [withoutDiagnostics, setWithoutDiagnostics] = useState(false)
  // A failed collection promises text and pictures only. Web and phone have no collector, but offer the device snapshot.
  const listed = gathered?.bundle && gathered.items.length ? gathered : null
  const diagnosticItems = attachments === 'failed' ? [] : [...(listed?.items ?? []), { kind: 'device' as const, bytes: null }]
  const sendDiagnostics = diagnosticItems.length > 0 && !withoutDiagnostics
  const [submitted, setSubmitted] = useState<'standard' | 'support' | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const validationMessage = (code: FeedbackValidationCode): string => ({
    'content-required': t('feedback.validation.contentRequired'),
    'content-too-long': t('feedback.validation.contentTooLong', { max: FEEDBACK_CONTENT_MAX }),
    'screenshot-count': t('feedback.validation.screenshotCount', { max: FEEDBACK_SCREENSHOT_MAX_COUNT }),
    'screenshot-type': t('feedback.validation.screenshotType'),
    'screenshot-size': t('feedback.validation.screenshotSize'),
  })[code]

  // 版本:与「设置 → 关于」同一份(lib/appVersion.ts)。未知时诊断行画占位;提交时取值。
  const versionReading = useReplica(appVersion, [])

  // 把当前表单快照进 ref,供关窗写草稿 + 载入时判「是否仍为空态」(避免闭包读到旧值)。
  const submittedRef = useRef(false)
  const draftRef = useRef({ content, shots })
  draftRef.current = { content, shots }

  // StrictMode 可能重跑读取。只让仍有效的请求回填尚未编辑的表单。
  useEffect(() => {
    if (!user) return
    let alive = true
    void loadFeedbackDraft(user.id).then((draft) => {
      if (!alive || !draft) return
      const cur = draftRef.current
      if (cur.content !== '' || cur.shots.some((s) => s.id !== WINDOW_SHOT)) return // 用户在编辑 → 别覆盖
      setContent(draft.content)
      setShots([...cur.shots, ...draft.images])
    })
    return () => { alive = false }
  }, [user])

  const addImages = async (files: File[]) => {
    let count = draftRef.current.shots.length
    for (const file of files) {
      const invalid = validateFeedbackScreenshot(file, count)
      if (invalid) {
        toast(validationMessage(invalid), 'error')
        continue
      }
      try {
        const dataUrl = await fileToDataUrl(file)
        count += 1
        setShots((prev) => [...prev, { id: crypto.randomUUID(), dataUrl, name: file.name || 'screenshot.png' }])
      } catch (err) {
        toast(messageForUser(err, { fallback: t('feedback.screenshotReadFailed'), scope: 'feedback/screenshot' }), 'error')
      }
    }
  }

  // Ctrl/Cmd+V 粘贴:从 clipboardData 提图片文件(同 InputArea 范式);有图才拦截,纯文本粘贴照常落输入框。
  const handlePaste = (e: React.ClipboardEvent) => {
    const imgs = Array.from(e.clipboardData.items)
      .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter((f): f is File => f !== null)
    if (imgs.length > 0) {
      e.preventDefault()
      void addImages(imgs)
    }
  }

  // 草稿截图从没上传。删除只改本地状态，云端没有孤儿要清。
  const removeShot = (id: string) => setShots((prev) => prev.filter((shot) => shot.id !== id))

  // 关闭暂存草稿，取消明确弃稿。
  // X, Escape and backdrop mean leave and return to the draft. Cancel means discard; keep these outcomes distinct.
  const handleClose = () => {
    if (user && !submittedRef.current) {
      const d = draftRef.current
      const draft = { content: d.content, images: d.shots.filter((s) => s.id !== WINDOW_SHOT) }
      if (isFeedbackDraftEmpty(draft)) void clearFeedbackDraft(user.id)
      else void saveFeedbackDraft(user.id, draft)
    }
    onClose()
  }

  // Cancel bypasses Sheet.onClose so the close handler cannot put a deliberately discarded draft back.
  const handleCancel = () => {
    if (user) void clearFeedbackDraft(user.id)
    onClose()
  }

  const handleSubmit = async () => {
    if (!user) return
    const invalid = validateFeedbackDraft({ content })
    if (invalid) {
      toast(validationMessage(invalid), 'info')
      return
    }
    setSubmitting(true)
    try {
      await submitFeedbackWithScreenshots({
        userId: user.id,
        content,
        // 打开反馈的轮次已标明问题模块，无须再请用户选择。
        module: context.turn ? 'turn' : 'app',
        screenshots: [
          ...shots.map((shot) => dataUrlToFile(shot.dataUrl, shot.name)),
          ...(sendDiagnostics && listed?.bundle ? [new File([listed.bundle], 'diagnostics.json.gz', { type: 'application/gzip' })] : []),
        ],
        appVersion: await appVersion.fetch(),
        platform: platform.kind,
        diagnostics: sendDiagnostics ? collectFeedbackDiagnostics(context) : {},
      })
      submittedRef.current = true
      await clearFeedbackDraft(user.id)
      if (!support) toast(t('feedback.submitted'), 'success')
      // 提交成功后停在致谢态：感谢发生在用户已经付出之后，不应立刻关窗。
      setSubmitted(support ? 'support' : 'standard')
    } catch (err) {
      // 落库/上传失败:清掉本次刚传上去的孤儿(它们已无引用),草稿仍在本地可重试(不清)。fail loud。
      toast(messageForUser(err, { fallback: t('feedback.submitFailed'), scope: 'feedback/submit' }), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const fieldLabel: React.CSSProperties = { ...fields.labelType, color: 'var(--fg)', marginBottom: 'var(--feedback-label-gap, 6px)' }
  const required = <span style={{ color: fields.requiredColor }}>{mobile ? '*' : ' *'}</span>

  const screenshots = () => <>
    {/* 截图(可选,多张;粘贴或选文件;提交才上传) */}
    <div className="gg-feedback-shots-label" style={fieldLabel}>
      {t('feedback.screenshots')}
      <span style={{ fontWeight: 400, color: 'var(--muted-fg)' }}>
        {shots.length > 0
          ? t('feedback.screenshotsAdded', { count: shots.length })
          : t('feedback.screenshotsOptional')}
      </span>
    </div>
    <div data-image-gallery="" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 'var(--feedback-gallery-gap, 12px)' }}>
      {shots.map((s) => (
        <div key={s.id} style={{ position: 'relative', width: 64, height: 64 }}>
          <img src={s.dataUrl} alt={s.name} data-image-viewer-src={s.dataUrl} onClick={(e) => openImageFromThumb(e.currentTarget)} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 'var(--radius-control)', border: '1px solid var(--border-strong)', cursor: 'zoom-in' }} />
          <button
            type="button"
            onClick={() => removeShot(s.id)}
            title={t('feedback.removeScreenshot')}
            aria-label={t('feedback.removeScreenshotLabel', { name: s.name })}
            style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: 'var(--radius-capsule)', border: 'none', background: 'var(--fg)', color: 'var(--bg)', fontSize: 'var(--font-caption)', lineHeight: 1, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
          >
            ×
          </button>
        </div>
      ))}
      {shots.length < FEEDBACK_SCREENSHOT_MAX_COUNT && (
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="gg-feedback-add-shot"
          title={t('feedback.addScreenshot')}
          aria-label={t('feedback.addScreenshot')}
          style={{ ...fields.addSize, borderRadius: 'var(--feedback-control-radius, var(--radius-control))', background: 'transparent', color: 'var(--faint-fg)', fontSize: 22, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
        >
          {mobile ? <Plus size={24} /> : '+'}
        </button>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => { void addImages(Array.from(e.target.files ?? [])); if (fileInputRef.current) fileInputRef.current.value = '' }}
        style={{ display: 'none' }}
      />
    </div>
  </>

  const diagnostics = () => (
    <div data-testid="feedback-attachments" className="max-[719px]:mb-4 rounded-[var(--radius-control)] bg-[var(--muted)] px-2 py-2 text-xs text-[var(--faint-fg)]">
      {/* 标题和「可能含什么」共用一格:手机上这一格本来就是两行高,说明另起一行会把下面的开关挤出屏幕。 */}
      <div className="mb-1">
        <div>
          <div className="mb-1 max-[719px]:mb-0 font-semibold text-[var(--fg)]">{t('feedback.attachments.title')}</div>
          {attachments === 'failed'
            ? <div className="text-[var(--danger)]">{t('feedback.attachments.failed')}</div>
            : <div>{t('feedback.attachments.contents')}</div>}
        </div>
      </div>
      {/* 开关关掉的就是这几行(诊断包里的各项 + 设备与窗口信息);关掉时划掉并写「不发送」,版本照发。 */}
      {diagnosticItems.map((item) => (
        <div key={item.kind} data-sent={sendDiagnostics} className="flex justify-between gap-2">
          <span className={sendDiagnostics ? undefined : 'line-through'}>{t(`feedback.attachments.${item.kind}`)}</span>
          <span className="shrink-0">{!sendDiagnostics ? t('feedback.attachments.notSent') : item.bytes === null ? null : formatBytes(item.bytes)}</span>
        </div>
      ))}
      <div className="flex justify-between gap-2">
        {versionReading.state === 'value'
          ? <span>{t('feedback.attachments.environment', { version: versionReading.value })}</span>
          : <Unknown className="w-48" />}
      </div>
      {diagnosticItems.length > 0 && (
        <label className="mt-2 flex items-center gap-2">
          <Switch checked={withoutDiagnostics} onCheckedChange={setWithoutDiagnostics} aria-label={t('feedback.attachments.off')} />
          <span className="text-[var(--fg)]">{t('feedback.attachments.off')}</span>
        </label>
      )}
    </div>
  )

  return (
    <Sheet onClose={handleClose} focusFrame={mobile} mobileFitContent dimNested="soft" desktopWidth="min(440px, 100%)" desktopMaxHeight="min(88vh, calc(100dvh - 32px))" testId="feedback-modal" ariaLabel={t('feedback.title')}>
      {mobile && <PhoneBottomSheetHeader title={t('feedback.title')} closeLabel={t('feedback.close')} onClose={handleClose} disabled={submitting} />}
      <div className="gg-feedback-form" onPaste={handlePaste} style={{ position: 'relative', padding: mobile ? '0 20px max(20px, env(safe-area-inset-bottom))' : 20, display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' }}>
        {!mobile && <IconButton onClick={handleClose} title={t('feedback.close')} aria-label={t('feedback.close')} className="gg-feedback-close !absolute top-4 right-4"><X size={16} /></IconButton>}

        {submitted ? (
          // 致谢态:表单让位给咕咕(点阵插画,与各处空态同一套 ui/Illustration)。进场沿用 Sheet 那条已调好的
          // pop-in —— 时长曲线读 token,与 sheetMotion.ts 里桌面卡片那条同源(#4323);reduced-motion 下退化为静止。
          <div
            data-testid="feedback-thanks"
            role="status"
            className="animate-[gg-sheet-pop-in_var(--dur-med)_var(--ease-spring)] motion-reduce:animate-none"
            style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '18px 6px 4px', gap: 0 }}
          >
            <Illustration name="feedback-thanks" />
            <div style={{ fontSize: 'var(--font-heading)', fontWeight: 600, color: 'var(--fg)', marginTop: 16 }}>{t('feedback.thanks.title')}</div>
            {submitted === 'support' && <p className="mt-2 text-[length:var(--font-body)] text-[var(--text-secondary)]">{t('feedback.thanks.reply')}</p>}
          </div>
        ) : (
        <>
        {!mobile && <h3 className="gg-feedback-title" style={{ fontSize: fields.titleSize, lineHeight: 'var(--lh-title)', fontWeight: 600, color: 'var(--fg)', marginBottom: context.summary ? 4 : 16 }}>{t('feedback.title')}</h3>}
        {context.summary && <div data-testid="feedback-summary" className="mb-3 text-xs text-[var(--muted-fg)]">{context.summary}</div>}

        <div style={{ overflowY: 'auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {/* 问题描述(必填,限长计数) */}
          <div className="gg-feedback-description-label" style={fieldLabel}>{t('feedback.description')}{required}</div>
          <div className="gg-feedback-description" style={{ position: 'relative', marginBottom: 'var(--feedback-description-gap, 14px)' }}>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={FEEDBACK_CONTENT_MAX}
              rows={4}
              placeholder={t('feedback.descriptionPlaceholder')}
              style={{ ...fields.description, width: '100%', borderRadius: 'var(--feedback-control-radius, var(--radius-control))', background: 'var(--muted)', fontSize: mobile ? 'var(--font-prose-phone)' : 'var(--font-body)', lineHeight: mobile ? 'var(--lh-prose-phone)' : undefined, color: 'var(--fg)', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' }}
            />
            <span className="gg-feedback-count" style={{ ...fields.counter, fontSize: 'var(--font-caption)', color: 'var(--muted-fg)' }}>
              {content.length}/{FEEDBACK_CONTENT_MAX}
            </span>
          </div>

          {screenshots()}
          {diagnostics()}
        </div>

        <FeedbackActions mobile={mobile} submitting={submitting} onCancel={handleCancel} onSubmit={() => void handleSubmit()} />
        </>
        )}

        {submitted && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 20 }}>
            <Button variant="primary" onClick={onClose}>
              {t('feedback.thanks.done')}
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  )
}
