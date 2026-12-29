import { describe, expect, it } from 'vitest'
import type { TFunction } from 'i18next'
import { quoteLineText } from '../../../../apps/desktop/src/components/chat/quoteLineText'

// The copy itself is the catalog's; here a key names it, with its values.
const t = ((key: string, values?: Record<string, string>) => values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction<'messaging'>
const line = (content: string | null, more: { gone?: boolean; words?: string | null } = {}) =>
  quoteLineText(t, { id: 'quoted', content, gone: more.gone }, more.words)

const IMAGE = '[附件] screenshot.png (image/png)\n[Size] 169267\n[Kind] image'
const FILE = '[附件] release-plan.pdf (application/pdf)\n[Size] 169267\n[Kind] file'
const VOICE = '[附件] voice.m4a (audio/mp4)\n[语音] durationMs=5000\n[转写] 九点东门见'

describe('quoteLineText: a quoted message as one line (@@@quote-line-text)', () => {
  it.each([
    ['words', '周六几点集合？', '周六几点集合？'],
    ['Markdown, read as text (inline code stays as written)', '**Ship** the [release](https://example.test) `today`', 'Ship the release `today`'],
    ['lines joined with one space', 'Run this:\n\n  then   tell me', 'Run this: then tell me'],
    ['Chinese lines joined with no space', '跑这个看看：\n```\npnpm test\n```\n不行再说', '跑这个看看：不行再说'],
    ['a backtick code block alone, by its first line', '```\npnpm -s lint:source\npnpm typecheck\n```', 'pnpm -s lint:source'],
    ['a tilde code block alone, by its first line', '~~~sh\nmake build\n~~~', 'make build'],
    ['Markdown that is only a picture', '![](https://example.test/a.png)', 'quoteLine.image'],
    ['an attached picture', IMAGE, 'quoteLine.image'],
    ['an attached file, with its name', FILE, 'quoteLine.file {"name":"release-plan.pdf"}'],
    ['a voice message, never its transcript', VOICE, 'quoteLine.voice'],
    ['a widget, by its text', '{"v":2,"text":"本周值班表","spec":{}}', '本周值班表'],
  ])('%s', (_what, content, text) => {
    expect(line(content)).toEqual({ card: null, text })
  })

  it('a composer card gives its words, and its type for the head in the sender\'s place', () => {
    expect(line('{"v":1,"type":"task","text":"整理发布清单"}')).toEqual({ card: 'task', text: '整理发布清单' })
  })

  it.each([
    ['no words left', null, {}],
    ['blank words', '   \n', {}],
    ['a retracted original, even with its words still at hand', '撤回前的原话', { gone: true }],
    ['a retracted original quoted by an excerpt', '撤回前的原话', { gone: true, words: '原话' }],
  ])('%s reads as gone, one sentence for all', (_what, content, more) => {
    expect(line(content, more)).toEqual({ card: null, text: 'quoteLine.gone' })
  })

  it('an excerpt shows the words picked, not the message\'s kind', () => {
    expect(line(IMAGE, { words: 'the caption picked' })).toEqual({ card: null, text: 'the caption picked' })
  })
})
