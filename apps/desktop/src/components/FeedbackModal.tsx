import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../store/auth'
import { useToast } from './toastContext'
import { Sheet } from './ui/Sheet'
import { Button } from './ui/Button'
import { Illustration } from './ui/Illustration'
import { Switch } from './ui/Switch'
import { platform } from '../platform'
import { appVersion } from '../lib/appVersion'
import { useReplica, type Reading } from '../lib/replica'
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

// @@@2062 问题反馈弹窗:截图改「提交才上传」——草稿期图只以 dataURL 留本地(粘贴 Ctrl/Cmd+V 或选文件),
// 关窗(X / 取消 / Esc / 背景点击)保留草稿到 IndexedDB、重开续填,提交时才上传进私有桶(未提交绝不上传,
// 隐私红线天然满足)。单张删走缩略图右上角 ×(与关弹窗的 × 正交)。成功/失败/边界都有明确 toast,禁静默。
// 附件由 FeedbackHost 在开窗前收好:窗口截图是「截图」里的第一张(同一套缩略图,点开看、× 删,删了不传,
// 不进草稿);会话记录、agent 记录、日志、设备与窗口信息只列出每一项和大小,一个「不附带诊断信息」总开关,
// ❌ 逐项勾选或预览(v3)。开关关掉的各行就地划掉、写「不发送」——列表即实际负载。
const WINDOW_SHOT = 'window'
export function FeedbackModal({ context, attachments, onClose }: {
  context: FeedbackContext
  /** null: this host gathers none (web, phone). 'failed': gathering failed (logged), said in the form. */
  attachments: FeedbackAttachments | 'failed' | null
  onClose: () => void
}) {
  const { t } = useTranslation('settings')
  const { user } = useAuth()
  const { toast } = useToast()

  const [content, setContent] = useState('')
  const gathered = attachments === 'failed' ? null : attachments
  const [shots, setShots] = useState(() => initialFeedbackScreenshots(gathered))
  const [submitting, setSubmitting] = useState(false)
  const [withoutDiagnostics, setWithoutDiagnostics] = useState(false)
  // 提交成功后停在致谢态(而不是立刻关窗):感谢发生在用户已经付出之后,这一刻本来是空的。
  const [submitted, setSubmitted] = useState(false)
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

  // 开窗:载入上次未提交的草稿(文字 + 图),续填。仅在表单仍是初始空态时回填——新挂载(重开)
  // 是空态 → 续填;若 user 引用变化(owner token resync)重跑时用户可能正在编辑(非空)→ 不覆盖。
  // ❌ 不用 loadedRef「只载一次」守卫:它与 React StrictMode 双调用 + alive 清理相冲——run1 置 ref 后被
  // 自身 cleanup 设 alive=false 吞掉回填,run2 又被 ref 挡掉 → 重开草稿彻底丢(e2e 实测)。
  useEffect(() => {
    if (!user) return
    let alive = true
    void loadFeedbackDraft(user.id).then((draft) => {
      if (!alive || !draft) return
      const cur = draftRef.current
      if (!isUntouchedFeedbackDraft(cur)) return // 用户在编辑 → 别覆盖
      setContent(draft.content)
      setShots([...cur.shots, ...draft.images])
    })
    return () => { alive = false }
  }, [user])

  // 校验 + 追加图(粘贴 / 选文件共用)。fail loud:非图 / 超大 / 超 4 张 明确提示。
  const addImages = (files: File[]) =>
    appendFeedbackImages(files, draftRef, setShots, {
      invalid: (code) => toast(validationMessage(code), 'error'),
      unreadable: (error) => toast(t('feedback.screenshotReadFailed', { error }), 'error'),
    })

  // Ctrl/Cmd+V 粘贴:从 clipboardData 提图片文件(同 InputArea 范式);有图才拦截,纯文本粘贴照常落输入框。
  const handlePaste = (e: React.ClipboardEvent) => {
    const imgs = clipboardImages(e.clipboardData.items)
    if (imgs.length > 0) {
      e.preventDefault()
      void addImages(imgs)
    }
  }

  const removeShot = (id: string) => {
    // 草稿图从没进桶,删除只是移出本地状态——无孤儿可清(隐私红线)。
    setShots((prev) => prev.filter((s) => s.id !== id))
  }

  // 关窗 = 保留草稿(X 图标 / Esc / 背景点击):未提交且非空 → 存草稿续填;空草稿 → 清残留。
  // (语义假设,issue「点 X(非取消)保留」:X/Esc/背景=「暂离,回头补」保留;取消按钮=「弃稿」→ handleCancel。
  //  owner 评论区若要取消也保留,把 handleCancel 换成 handleClose 即可。)
  const handleClose = () => {
    if (user && !submittedRef.current) {
      saveUnsubmittedFeedbackDraft(user.id, draftRef.current)
    }
    onClose()
  }

  // 取消 = 弃稿:清掉本地草稿(从没进桶,无孤儿)并关闭。取消按钮直接调本函数(不经 Sheet.onClose),
  // 故不会再触发 handleClose 把状态写回草稿。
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
        // 不再让人选「问题模块」:从哪一轮打开的已经说明了是哪一块。
        module: context.turn ? 'turn' : 'app',
        screenshots: feedbackFiles(shots, withoutDiagnostics, gathered),
        appVersion: await appVersion.fetch(),
        platform: platform.kind,
        diagnostics: withoutDiagnostics ? {} : collectFeedbackDiagnostics(context),
      })
      submittedRef.current = true
      await clearFeedbackDraft(user.id)
      toast(t('feedback.submitted'), 'success')
      setSubmitted(true)
    } catch (err) {
      // 落库/上传失败:清掉本次刚传上去的孤儿(它们已无引用),草稿仍在本地可重试(不清)。fail loud。
      toast(t('feedback.submitFailed', { error: (err as Error).message }), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const fieldLabel: React.CSSProperties = { fontSize: 'var(--font-body)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: 6 }
  const required = <span style={{ color: 'var(--badge-red)' }}> *</span>

  return (
    <Sheet onClose={handleClose} desktopWidth="min(440px, 100%)" desktopMaxHeight="min(88vh, calc(100dvh - 32px))" testId="feedback-modal" ariaLabel={t('feedback.title')}>
      <div onPaste={handlePaste} style={{ position: 'relative', padding: '22px 22px 20px', display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'hidden' }}>
        <button
          type="button"
          onClick={handleClose}
          title={t('feedback.close')}
          aria-label={t('feedback.close')}
          style={{ position: 'absolute', top: 18, right: 18, border: 'none', background: 'transparent', color: 'var(--faint-fg)', cursor: 'pointer', padding: 0, display: 'grid', placeItems: 'center' }}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="12" r="10" /><path strokeLinecap="round" d="m14.5 9.5l-5 5m0-5l5 5" /></g></svg>
        </button>

        {submitted ? (
          // 致谢态:表单让位给咕咕(墨线插画,与各处空态同一套 ui/Illustration)。进场沿用 Sheet 那条已调好的
          // pop-in —— 时长曲线读 token,与 sheetMotion.ts 里桌面卡片那条同源(#4323);reduced-motion 下退化为静止。
          <div
            data-testid="feedback-thanks"
            className="animate-[gg-sheet-pop-in_var(--dur-med)_var(--ease-spring)] motion-reduce:animate-none"
            style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '18px 6px 4px', gap: 0 }}
          >
            <Illustration name="feedback-thanks" className="w-[112px]" />
            <div style={{ fontSize: 'var(--font-heading)', fontWeight: 600, color: 'var(--text-primary)', marginTop: 16 }}>{t('feedback.thanks.title')}</div>
          </div>
        ) : (
        <>
        <FeedbackFormHeading t={t} summary={context.summary} />

        <div style={{ overflowY: 'auto', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {/* 问题描述(必填,限长计数) */}
          <div style={fieldLabel}>{t('feedback.description')}{required}</div>
          <div style={{ position: 'relative', marginBottom: 14 }}>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={FEEDBACK_CONTENT_MAX}
              rows={4}
              placeholder={t('feedback.descriptionPlaceholder')}
              style={{ width: '100%', resize: 'vertical', minHeight: 88, padding: '9px 11px 22px', borderRadius: 'var(--radius-control)', border: '1px solid var(--border-strong)', background: 'var(--muted)', fontSize: 'var(--font-body)', color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' }}
            />
            <span style={{ position: 'absolute', right: 10, bottom: 8, fontSize: 'var(--font-caption)', color: 'var(--faint-fg)' }}>
              {content.length}/{FEEDBACK_CONTENT_MAX}
            </span>
          </div>

          <FeedbackScreenshots
            t={t}
            fieldLabel={fieldLabel}
            shots={shots}
            fileInputRef={fileInputRef}
            addImages={addImages}
            removeShot={removeShot}
          />
          <FeedbackDiagnostics
            t={t}
            items={gathered?.items}
            gatheringFailed={attachments === 'failed'}
            withoutDiagnostics={withoutDiagnostics}
            setWithoutDiagnostics={setWithoutDiagnostics}
            versionReading={versionReading}
          />
        </div>

        {/* 底部:取消 / 提交 */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleCancel}
          >
            {t('feedback.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void handleSubmit()}
            disabled={submitting}
          >
            {submitting ? t('feedback.submitting') : t('feedback.submit')}
          </Button>
        </div>
        </>
        )}

        {submitted && (
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 20 }}>
            <Button variant="primary" size="sm" onClick={onClose}>
              {t('feedback.thanks.done')}
            </Button>
          </div>
        )}
      </div>
    </Sheet>
  )
}

type TranslateFeedback = ReturnType<typeof useTranslation<'settings'>>['t']
type FeedbackDraftSnapshot = { content: string; shots: FeedbackDraftImage[] }

function initialFeedbackScreenshots(gathered: FeedbackAttachments | null): FeedbackDraftImage[] {
  return gathered?.screenshot ? [{ id: WINDOW_SHOT, dataUrl: gathered.screenshot, name: 'window.jpg' }] : []
}

function isUntouchedFeedbackDraft({ content, shots }: FeedbackDraftSnapshot): boolean {
  return content === '' && !shots.some((shot) => shot.id !== WINDOW_SHOT)
}

async function appendFeedbackImages(
  files: File[],
  draftRef: RefObject<FeedbackDraftSnapshot>,
  setShots: Dispatch<SetStateAction<FeedbackDraftImage[]>>,
  report: { invalid: (code: FeedbackValidationCode) => void; unreadable: (error: string) => void },
): Promise<void> {
  if (files.length === 0) return
  let count = draftRef.current.shots.length
  for (const file of files) {
    const invalid = validateFeedbackScreenshot(file, count)
    if (invalid) {
      report.invalid(invalid)
      continue
    }
    try {
      const dataUrl = await fileToDataUrl(file)
      count += 1
      setShots((prev) => [...prev, { id: crypto.randomUUID(), dataUrl, name: file.name || 'screenshot.png' }])
    } catch (err) {
      report.unreadable((err as Error).message)
    }
  }
}

function saveUnsubmittedFeedbackDraft(userId: string, { content, shots }: FeedbackDraftSnapshot): void {
  const draft = { content, images: shots.filter((shot) => shot.id !== WINDOW_SHOT) }
  if (isFeedbackDraftEmpty(draft)) void clearFeedbackDraft(userId)
  else void saveFeedbackDraft(userId, draft)
}

function feedbackFiles(
  shots: FeedbackDraftImage[],
  withoutDiagnostics: boolean,
  gathered: FeedbackAttachments | null,
): File[] {
  return [
    ...shots.map((shot) => dataUrlToFile(shot.dataUrl, shot.name)),
    ...(withoutDiagnostics || !gathered?.bundle ? [] : [new File([gathered.bundle], 'diagnostics.json.gz', { type: 'application/gzip' })]),
  ]
}

function clipboardImages(items: DataTransferItemList): File[] {
  return Array.from(items)
    .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
    .map((it) => it.getAsFile())
    .filter((f): f is File => f !== null)
}

function FeedbackFormHeading({ t, summary }: { t: TranslateFeedback; summary?: string }) {
  return (
    <>
      <h3 style={{ fontSize: 'var(--font-heading)', fontWeight: 600, color: 'var(--text-primary)', marginBottom: summary ? 4 : 16 }}>{t('feedback.title')}</h3>
      {summary && <div data-testid="feedback-summary" className="mb-3 text-xs text-[var(--faint-fg)]">{summary}</div>}
    </>
  )
}

function FeedbackScreenshots({ t, fieldLabel, shots, fileInputRef, addImages, removeShot }: {
  t: TranslateFeedback
  fieldLabel: React.CSSProperties
  shots: FeedbackDraftImage[]
  fileInputRef: RefObject<HTMLInputElement | null>
  addImages: (files: File[]) => Promise<void>
  removeShot: (id: string) => void
}) {
  return (
    <>
      {/* 截图(可选,多张;粘贴或选文件;提交才上传) */}
      <div style={fieldLabel}>
        {t('feedback.screenshots')}
        <span style={{ fontWeight: 400, color: 'var(--faint-fg)' }}>
          {shots.length > 0
            ? t('feedback.screenshotsAdded', { count: shots.length })
            : t('feedback.screenshotsOptional')}
        </span>
      </div>
      <div data-image-gallery="" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        {shots.map((s) => (
          <div key={s.id} style={{ position: 'relative', width: 64, height: 64 }}>
            <img src={s.dataUrl} alt={s.name} data-image-viewer-src={s.dataUrl} onClick={(e) => openImageFromThumb(e.currentTarget)} style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: 'var(--radius-control)', border: '1px solid var(--border-strong)', cursor: 'zoom-in' }} />
            <button
              type="button"
              onClick={() => removeShot(s.id)}
              title={t('feedback.removeScreenshot')}
              aria-label={t('feedback.removeScreenshotLabel', { name: s.name })}
              style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: 'var(--radius-capsule)', border: 'none', background: 'var(--text-primary)', color: 'var(--bg)', fontSize: 'var(--font-caption)', lineHeight: 1, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
            >
              ×
            </button>
          </div>
        ))}
        {shots.length < FEEDBACK_SCREENSHOT_MAX_COUNT && (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={t('feedback.addScreenshot')}
            aria-label={t('feedback.addScreenshot')}
            style={{ width: 64, height: 64, borderRadius: 'var(--radius-control)', border: '1.5px dashed var(--border-strong)', background: 'transparent', color: 'var(--faint-fg)', fontSize: 22, cursor: 'pointer', display: 'grid', placeItems: 'center' }}
          >
            +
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
  )
}

function FeedbackDiagnostics({
  t, items, gatheringFailed, withoutDiagnostics, setWithoutDiagnostics, versionReading,
}: {
  t: TranslateFeedback
  items: FeedbackAttachments['items'] | undefined
  gatheringFailed: boolean
  withoutDiagnostics: boolean
  setWithoutDiagnostics: (checked: boolean) => void
  versionReading: Reading<string>
}) {
  return (
    <div data-testid="feedback-attachments" className="mb-4 rounded-[var(--radius-control)] bg-[var(--muted)] px-2 py-2 text-xs text-[var(--faint-fg)]">
      <div className="mb-1 font-semibold text-[var(--text-primary)]">{t('feedback.attachments.title')}</div>
      {gatheringFailed && <div className="text-[var(--badge-red)]">{t('feedback.attachments.failed')}</div>}
      {/* 开关关掉的就是这几行(诊断包里的各项 + 设备与窗口信息);关掉时划掉并写「不发送」,版本照发。 */}
      {[...(items ?? []), { kind: 'device' as const, bytes: null }].map((item) => (
        <div key={item.kind} data-sent={!withoutDiagnostics} className="flex justify-between gap-2">
          <span className={withoutDiagnostics ? 'line-through' : undefined}>{t(`feedback.attachments.${item.kind}`)}</span>
          <span className="shrink-0">{withoutDiagnostics ? t('feedback.attachments.notSent') : item.bytes === null ? null : formatBytes(item.bytes)}</span>
        </div>
      ))}
      <div className="flex justify-between gap-2">
        {versionReading.state === 'value'
          ? <span>{t('feedback.attachments.environment', { version: versionReading.value })}</span>
          : <Unknown className="w-48" />}
      </div>
      <label className="mt-2 flex items-center gap-2">
        <Switch checked={withoutDiagnostics} onCheckedChange={setWithoutDiagnostics} aria-label={t('feedback.attachments.off')} />
        <span className="text-[var(--text-primary)]">{t('feedback.attachments.off')}</span>
      </label>
    </div>
  )
}
