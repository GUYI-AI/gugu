// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { attachmentEnvelope } from '@gugu/core/shared/ui/attachmentModels'
import { fileLimitNotice, fileTooLargeNotice, fileUsageRatio, notifyDownloadLimit } from '@/lib/files/fileLimitNotice'
import { fileSendFailures } from '@/lib/files/fileSendFailure'
import { chatSendFailureNotice } from '@/components/chat/chatSendFailureNotice'
import { i18n, registerLocaleNamespace } from '@/i18n/runtime'

registerLocaleNamespace('resourceOffer', { 'zh-CN': { label: '团队版' }, 'en-US': { label: 'team plan' } })

const fixture = vi.hoisted(() => ({ phone: false, billing: true, notify: vi.fn(), dismiss: vi.fn(), settings: vi.fn() }))
vi.mock('@/hooks/useMobileShell', () => ({ readMobileShell: () => fixture.phone }))
vi.mock('@/lib/appLinks', () => ({ billingLinksAvailable: () => fixture.billing }))
vi.mock('@/lib/notices', () => ({ notify: fixture.notify, dismissNotice: fixture.dismiss }))
vi.mock('@renderer/lib/open-shell-settings', () => ({ openShellSettings: fixture.settings }))
const t = i18n.getFixedT(null, 'messaging') as unknown as Parameters<typeof chatSendFailureNotice>[2]
const large = '文件 71 MB，单个文件最大 37 MB。请压缩或拆分后上传。'
const full = '你的文件存储已满（13 GB/13 GB），暂时传不了新文件。请清理不用的文件再上传。'

beforeEach(() => {
  vi.clearAllMocks()
  fixture.phone = false
  fixture.billing = true
})

it('keeps unreturned words, removes redundant guidance, and never promotes on phones or without billing', () => {
  const send = () => chatSendFailureNotice([new File([], 'clip.mov')], new Error(large), t, 'draft')
  expect(send()).toMatchObject({ title: '「clip.mov」没有发送：文件 71 MB，单个文件最大 37 MB。', tier: 'error',
    description: expect.anything(), action: { label: '了解团队版' } })
  fixture.phone = true
  expect(send().action).toBeUndefined()
  fixture.phone = false
  fixture.billing = false
  expect(send().action).toBeUndefined()
})

it('says which picked files are over this account’s limit, and how big a file may be', () => {
  const sized = (name: string, size: number) => Object.defineProperty(new File([], name), 'size', { value: size })
  const mib = 1024 * 1024
  expect(fileTooLargeNotice([sized('clip.mov', 30 * mib)], 25 * mib)).toMatchObject({ tier: 'error',
    title: '「clip.mov」30.0 MB，单个文件最大 25 MB。请压缩或拆分后再添加。', action: { label: '了解团队版' } })
  expect(fileTooLargeNotice([sized('a.bin', 600 * mib), sized('b.bin', 700 * mib)], 500 * mib).title)
    .toBe('2 个文件超过单个上限 500 MB，没有添加：a.bin、b.bin。请压缩或拆分后再添加。')
})

it('offers file management on both platforms only for the personal meter', () => {
  for (const phone of [false, true]) {
    fixture.phone = phone
    const spec = fileLimitNotice('send', 'notes.txt', { cause: new Error(full) })!
    expect(spec.title).toContain('你的文件存储已满（13/13 GB），暂时传不了新文件。')
    expect(spec.action?.label).toBe('管理文件')
    spec.action!.onClick()
    expect(fixture.settings).toHaveBeenLastCalledWith('files')
    expect(fileLimitNotice('send', 'notes.txt', '团队文件存储已到上限（13 GB/13 GB）。请清理不用的文件再上传。')?.action).toBeUndefined()
  }
  expect(fileUsageRatio('950 MB/13 GB')).toBe('950 MB/13 GB')
})

it('uses the local reset from the core refusal and declines unrelated or untrusted errors', () => {
  const iso = '2032-03-01T00:00:00Z'
  const message = `本月下载已用完（19 GB/19 GB），${iso} 恢复。`
  const time = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))
  expect(notifyDownloadLimit('sample.txt', new Error(message))).toBe(true)
  expect(fixture.notify).toHaveBeenCalledWith(expect.objectContaining({ title: `「sample.txt」没有下载：本月下载已用完（19/19 GB），${time} 恢复。` }))
  expect(notifyDownloadLimit('sample.txt', message + 'detail')).toBe(false)
  expect(notifyDownloadLimit('sample.txt', '好友已到上限（17/17）。请移除好友。')).toBe(false)
  expect(fixture.notify).toHaveBeenCalledTimes(1)
})

it('ties a deferred refusal to the outbox id and removes only that notice on retry', () => {
  const failures = fileSendFailures()
  const record = { state: 'failed', lastError: large, clientMessageId: 'upload', senderUserId: 'viewer', chatId: 'room',
    payload: { contentType: 'attachment', content: attachmentEnvelope('clip.mov', 71, 'video/quicktime') } } as Parameters<typeof failures.update>[0]
  failures.update(record)
  const { key, title } = fixture.notify.mock.calls[0]![0]
  expect(title).toContain('「clip.mov」没有发送')
  failures.update({ ...record, clientMessageId: 'other', state: 'sending' })
  expect(fixture.dismiss).not.toHaveBeenCalled()
  failures.update({ ...record, state: 'sending' })
  expect(fixture.dismiss).toHaveBeenCalledExactlyOnceWith(key)
})
