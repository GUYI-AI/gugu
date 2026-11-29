import { dataClient, identityDb } from './supabase'
import { recentErrors } from './errorRingBuffer'
import { FEEDBACK_SCREENSHOT_BUCKET } from './feedbackMedia'
import { mobileListDiagnostics } from '../mobile/mobileListDiagnostics'
import { chatOnScreen } from './onScreenChat'
import { listRealtimeChannelRegistry } from './realtimeChannel'
import type { FeedbackAttachments, FeedbackContext } from '../../shared/feedback-attachments'

// @@@2037 问题反馈:校验 + 附件上传 + 落库 identity.feedback,由中台读。提交失败必须冒泡,禁静默。
// @@@2314 诊断快照与附件只在用户点提交那一刻上传,不提交不上传,非遥测;表单列出会带上的每一项。
// 附件(用户的图、窗口截图、诊断包 .json.gz)都进私有桶,路径一起记在 screenshot_paths。

export const FEEDBACK_CONTENT_MAX = 2000
export const FEEDBACK_SCREENSHOT_MAX_COUNT = 4
// 反馈截图的产品上限与私有存储限制一致。
export const FEEDBACK_SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024

export type FeedbackValidationCode =
  | 'content-required'
  | 'content-too-long'
  | 'screenshot-count'
  | 'screenshot-type'
  | 'screenshot-size'

export function validateFeedbackDraft(draft: { content: string }): FeedbackValidationCode | null {
  if (!draft.content.trim()) return 'content-required'
  if (draft.content.length > FEEDBACK_CONTENT_MAX) return 'content-too-long'
  return null
}

export function validateFeedbackScreenshot(
  file: { type: string; size: number },
  currentCount: number
): FeedbackValidationCode | null {
  if (currentCount >= FEEDBACK_SCREENSHOT_MAX_COUNT) return 'screenshot-count'
  if (!file.type.startsWith('image/')) return 'screenshot-type'
  if (file.size > FEEDBACK_SCREENSHOT_MAX_BYTES) return 'screenshot-size'
  return null
}

// 草稿保持在本机，只有明确提交时才上传到私有存储。
export async function uploadFeedbackScreenshot(file: File, userId: string): Promise<{ path: string }> {
  const safeName = file.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'screenshot'
  const path = `${userId}/${crypto.randomUUID()}-${safeName}`
  const { error } = await dataClient.storage.from(FEEDBACK_SCREENSHOT_BUCKET)
    .upload(path, file, { contentType: file.type, upsert: false })
  if (error) throw new Error(error.message)
  return { path }
}

/** The files the form gathered on this machine (window screenshot, diagnostics bundle), as uploads. */
export function feedbackAttachmentFiles(attachments: FeedbackAttachments | null): File[] {
  if (!attachments) return []
  return [
    ...(attachments.screenshot ? [new File([attachments.screenshot], 'window.jpg', { type: 'image/jpeg' })] : []),
    ...(attachments.bundle ? [new File([attachments.bundle], 'diagnostics.json.gz', { type: 'application/gzip' })] : []),
  ]
}

export async function cleanupFeedbackScreenshot(path: string): Promise<void> {
  const { error } = await dataClient.storage.from(FEEDBACK_SCREENSHOT_BUCKET).remove([path])
  if (error) console.warn('[feedback] failed to clean up orphaned screenshot:', path, error.message)
}

// 提交那一刻的一次性诊断快照(#2314 A 档字段清单)。纯读环境,无副作用。
export function collectFeedbackDiagnostics(context: FeedbackContext): Record<string, unknown> {
  return {
    context,
    chat_on_screen: chatOnScreen(),
    realtime: listRealtimeChannelRegistry().map(({ label, status, lastError }) => ({ label, status, lastError })),
    ua: navigator.userAgent,
    os_platform: navigator.platform,
    locale: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    screen: `${window.screen.width}x${window.screen.height}`,
    window: `${window.innerWidth}x${window.innerHeight}`,
    device_pixel_ratio: window.devicePixelRatio,
    title: document.title,
    online: navigator.onLine,
    uptime_seconds: Math.round(performance.now() / 1000),
    recent_errors: recentErrors(),
    mobile_list_diagnostics: mobileListDiagnostics.recent(),
  }
}

export async function submitFeedback(input: {
  userId: string
  content: string
  module: string
  screenshotPaths: string[]
  appVersion: string
  platform: string
  diagnostics: Record<string, unknown>
}): Promise<void> {
  const { error } = await identityDb.from('feedback').insert({
    user_id: input.userId,
    content: input.content.trim(),
    module: input.module,
    screenshot_paths: input.screenshotPaths,
    app_version: input.appVersion,
    platform: input.platform,
    diagnostics: input.diagnostics,
  })
  if (error) throw new Error(error.message)
}

/** Only objects from this failed submission are eligible for orphan cleanup. */
export async function submitFeedbackWithScreenshots(input: Omit<Parameters<typeof submitFeedback>[0], 'screenshotPaths'> & {
  screenshots: File[]
}): Promise<void> {
  // All uploads at once; the row is written after them, so it never points at a missing object.
  const uploads = await Promise.allSettled(input.screenshots.map((file) => uploadFeedbackScreenshot(file, input.userId)))
  const paths = uploads.flatMap((upload) => (upload.status === 'fulfilled' ? [upload.value.path] : []))
  try {
    const failed = uploads.find((upload) => upload.status === 'rejected')
    if (failed) throw failed.reason
    await submitFeedback({ ...input, screenshotPaths: paths })
  } catch (error) {
    await Promise.all(paths.map(cleanupFeedbackScreenshot))
    throw error
  }
}
