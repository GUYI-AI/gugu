// A failed platform tool tells the agent — and through it, people — what happened, whether it cost anything and what to do.
import { describe, expect, test } from 'vitest'
import { platformToolFailure, videoJobFailure } from '../../../../apps/desktop/electron/sessionpage/platform-tool-failure'

describe('platform tool failures read as sentences, with the charge stated', () => {
  test('a provider-failed video was refunded and asks the person before any retry', () => {
    const { message } = videoJobFailure('job-1', 'failed', 'generation_failed')
    expect(message).toContain('refused or failed it, most often for content moderation or copyright.')
    expect(message).toContain('This was not charged.')
    expect(message).toContain('ask how they want to change the prompt before trying again')
    expect(message).toMatch(/\(video job job-1\)$/)
    expect(message).not.toContain('generation_failed')
  })

  test('only the uncertain outcomes say "may be charged"', () => {
    const charged = (code: string | undefined, status = 'failed') => videoJobFailure('j', status, code).message
    expect(charged('generation_failed')).toContain('This was not charged.')
    expect(charged('submission_rejected')).toContain('This was not charged.')
    expect(charged('generation_timeout')).toContain('This may still be charged.')
    expect(charged('generation_timeout')).toContain('will not be posted to the chat')
    expect(charged('submission_unknown')).toContain('This may still be charged.')
    expect(charged(undefined, 'submission_unknown')).toContain('It is not certain whether the video request reached the provider')
    expect(charged(undefined, 'cancelled')).toContain('ended without a video (status cancelled)')
  })

  test('the generic form keeps one sentence order', () => {
    expect(platformToolFailure('It broke.', 'not-charged', 'Try again.').message).toBe('It broke. This was not charged. Try again.')
  })
})
