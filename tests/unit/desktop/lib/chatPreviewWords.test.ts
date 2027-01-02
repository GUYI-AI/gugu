import { afterEach, describe, expect, it, vi } from 'vitest'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { markdownPlainText } from '../../../../apps/desktop/src/lib/markdownPlainText'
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

  it('shows the words before an open code block, a line of a reply that is only code, and that a picture is one', () => {
    setLocalePreference('zh-CN')
    const shown = (text: string) => chatPreviewText({ last_message_preview: text, last_message_notice: null })
    expect(shown('查询语句如下。\n\n```sql\nSELECT *')).toBe('查询语句如下。')
    expect(shown('```sql\nSELECT *\nFROM orders')).toBe('SELECT *')
    expect(shown('![](https://example.test/a.png)')).toBe('[图片]')
  })

  it('keeps the cached words until sync provides the attachment count', () => {
    const oldRow = { last_message_preview: '[2 个附件]', last_message_notice: null }
    setLocalePreference('en-US')
    expect(chatPreviewText(oldRow)).toBe('[2 个附件]')
    expect(chatPreviewText({ ...oldRow, last_message_send_group_size: 2 })).toBe('[2 attachments]')
  })

  it.each([
    ['[left](u) [notes](<https://example.test/a)b>) [right](v)', 'left notes right'],
    ['See [notes](<https://example.test/a(b>) before Friday) then submit', 'See notes before Friday) then submit'],
    ['请看![图](<a ) b.png> "图 (")再确认', '请看再确认'],
    ['[notes](<https://example.test/a)b', 'notes'],
    ['[notes](<a)b incomplete\nKeep this) sentence', 'notes Keep this) sentence'],
  ])('keeps parentheses inside an angle-bracket destination out of the preview: %s', (source, words) => {
    expect(chatPreviewText({ last_message_preview: source })).toBe(words)
    expect(markdownPlainText(source)).toBe(words)
  })

  it('shows the words of a task list without its boxes, and keeps brackets the writer typed', () => {
    expect(markdownPlainText('周会前待办清单\n\n- [x] 汇总进度\n- [ ] 订会议室\n1. [X] 发议程')).toBe('周会前待办清单 汇总进度 订会议室 发议程')
    expect(markdownPlainText('- [1] 引用\n按 [x] 轴画')).toBe('[1] 引用 按 [x] 轴画')
  })

  it('draws a single message as its stored preview', () => {
    expect(chatPreviewText({ last_message_preview: 'hello', last_message_notice: null, last_message_send_group_size: null })).toBe('hello')
    expect(chatPreviewText({ last_message_preview: 'a.png', last_message_notice: null, last_message_send_group_size: 1 })).toBe('a.png')
  })
})

it('uses the viewer’s image label, not the private file name, for sticker previews', () => {
  const file = { last_message_preview: 'saved-sticker.webp', last_message_notice: null }
  const sticker = { ...file, last_message_is_sticker: true }
  setLocalePreference('zh-CN')
  expect(chatPreviewText(sticker)).toBe('图片')
  setLocalePreference('en-US')
  expect(chatPreviewText(sticker)).toBe('Image')
  expect(chatPreviewText(file)).toBe('saved-sticker.webp')
})

it('formats the latest call in place of the last message, using its own marker', () => {
  const file = { last_message_preview: 'sticker.webp', last_message_notice: null, last_message_is_sticker: true }
  const call = { chat_id: 'chat', message_id: 'call', seq: 1, created_at: '2026-12-01T00:00:00Z', preview: 'note.webp' }
  setLocalePreference('en-US')
  expect(chatPreviewText(file, call)).toBe('note.webp')
  expect(chatPreviewText(file, { ...call, is_sticker: true })).toBe('Image')
})

it('shows an html-render page by its words, and by the marker when it has none', () => {
  const read = (page: string) => chatPreviewText({ last_message_preview: ['~~~html-render', page, '~~~'].join('\n'), last_message_notice: null })
  setLocalePreference('en-US')
  expect(read('<p class="private">Ship now?</p>')).toBe('Ship now?')
  expect(read('<svg class="private"></svg>')).toBe('[Chart]')
})

it.each(['mermaid', 'svg'])('keeps a localized marker for %s without showing source', (kind) => {
  const content = ['~~~' + kind, 'private source', '~~~'].join('\n')
  const read = (text: string) => chatPreviewText({ last_message_preview: text, last_message_notice: null })
  setLocalePreference('zh-CN')
  expect(read(content)).toBe('[图表]')
  expect(read('字\n' + content)).toBe('字 [图表]')
  setLocalePreference('en-US')
  expect(read(content)).toBe('[Chart]')
  expect(read('text\n' + content)).toBe('text [Chart]')
  expect(chatPreviewText({ last_message_preview: 'unrelated', last_message_notice: null }, {
    chat_id: 'chat', message_id: 'call', seq: 1, created_at: '2026-12-01T00:00:00Z', preview: content,
  })).toBe('[Chart]')
})

describe('chat row gugu-link previews', () => {
  const chat = 'gugu-chat://99999999-9999-4999-8999-999999999999'
  const modelName = () => 'Research _Team_'
  it('shows cached names as literal draft text and preserves code', () => {
    expect(markdownPlainText('**see** <' + chat + '> `' + chat + '`', { resolveLink: modelName })).toBe('see Research _Team_ `' + chat + '`')
  })
  it('shows both the cached link name and the chart marker in the last-message and call previews', () => {
    setLocalePreference('en-US')
    const body = 'see [link](' + chat + ')\n~~~mermaid\nprivate source\n~~~'
    const call = { chat_id: 'chat', message_id: 'call', seq: 1, created_at: '2026-12-01T00:00:00Z', preview: body }
    expect(chatPreviewText({ last_message_preview: body }, null, modelName)).toBe('see Research _Team_ [Chart]')
    expect(chatPreviewText({ last_message_preview: 'unrelated' }, call, modelName)).toBe('see Research _Team_ [Chart]')
  })
  it.each(['gug…', 'gugu-file://99999999-9999-4999-8999-99999…', chat])('keeps only the label of a cut Markdown link (%s)', (href) => {
    const resolveLink = vi.fn(modelName)
    expect(chatPreviewText({ last_message_preview: '[说明.md](' + href }, null, resolveLink)).toBe('说明.md')
    expect(resolveLink).not.toHaveBeenCalled()
  })
  it('does not look up ordinary previews at all', () => {
    const resolveLink = vi.fn(modelName)
    expect(markdownPlainText('**draft**', { resolveLink })).toBe('draft')
    expect(chatPreviewText({ last_message_preview: 'ordinary last message' }, null, resolveLink)).toBe('ordinary last message')
    expect(resolveLink).not.toHaveBeenCalled()
  })
})
