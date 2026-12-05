import { afterEach, describe, expect, it } from 'vitest'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { chatPreviewText } from '../../../../apps/desktop/src/lib/systemNoticeText'

// The chat list's last-message line is made in the viewer's language when it is drawn: files sent at once are stored as
// their count, not as 「[2 个附件]」, so a language switch redraws the row (it used to keep the words of the moment it was
// projected until the app restarted).
afterEach(() => { setLocalePreference('zh-CN') })

describe('chat list preview words', () => {
  it('says how many files were sent at once, in the language of the moment it is drawn', () => {
    const chat = { last_message_preview: 'b.png', last_message_notice: null, last_message_send_group_size: 2 }
    setLocalePreference('zh-CN')
    expect(chatPreviewText(chat)).toBe('[2 个附件]')
    setLocalePreference('en-US')
    expect(chatPreviewText(chat)).toBe('[2 attachments]')
  })

  it('keeps the cached words until sync provides the attachment count', () => {
    const oldRow = { last_message_preview: '[2 个附件]', last_message_notice: null }
    setLocalePreference('en-US')
    expect(chatPreviewText(oldRow)).toBe('[2 个附件]')
    expect(chatPreviewText({ ...oldRow, last_message_send_group_size: 2 })).toBe('[2 attachments]')
  })

  it('draws a single message as its stored preview', () => {
    expect(chatPreviewText({ last_message_preview: 'hello', last_message_notice: null, last_message_send_group_size: null })).toBe('hello')
    expect(chatPreviewText({ last_message_preview: 'a.png', last_message_notice: null, last_message_send_group_size: 1 })).toBe('a.png')
  })
})
