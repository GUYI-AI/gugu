// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { submitFeedback, submitFeedbackWithScreenshots } from '@/lib/diagnostics/feedback'

const io = vi.hoisted(() => ({ upload: vi.fn(), insert: vi.fn() }))
vi.mock('@/lib/supabase', () => ({
  dataClient: { storage: { from: () => ({ upload: io.upload }) } },
  identityDb: { from: () => ({ insert: io.insert }) },
}))

const report = { userId: 'user', content: 'report', module: 'app', appVersion: '1', platform: 'web', diagnostics: {} }
it('blocks both error reports and screenshot uploads before the first write without feedback', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['billing']) })
  await expect(submitFeedback({ ...report, screenshotPaths: [] })).rejects.toThrow('Feedback is unavailable')
  await expect(submitFeedbackWithScreenshots({ ...report, screenshots: [new File(['x'], 'a.png')] })).rejects.toThrow('Feedback is unavailable')
  expect(io.upload).not.toHaveBeenCalled()
  expect(io.insert).not.toHaveBeenCalled()
})

it('writes the private screenshot path when feedback alone is offered', async () => {
  resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['feedback']) })
  io.upload.mockResolvedValue({ error: null })
  io.insert.mockResolvedValue({ error: null })
  await submitFeedbackWithScreenshots({ ...report, screenshots: [new File(['x'], 'a.png')] })
  expect(io.upload).toHaveBeenCalledTimes(1)
  expect(io.insert).toHaveBeenCalledWith(expect.objectContaining({ screenshot_paths: [io.upload.mock.calls[0]![0]] }))
})
