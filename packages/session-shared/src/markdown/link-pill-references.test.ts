import { describe, expect, it } from 'vitest'
import { linkPillReferences } from './dialect'

const key = '11111111-2222-4333-8444-555555555555'
const other = '22222222-1111-4333-8444-555555555555'

describe('the sent-message pill grammar exposes exact editable source ranges', () => {
  it.each([
    ['file', 'gugu-file://' + key + '?stamp=2026-12-10T01%3A22%3A30Z#range=销售!B2:D4'],
    ['file', 'gugu-dev://file/' + key],
    ['chat', 'GUGU-CHAT://' + key + '/'],
    ['chat', 'gugu-chat://' + key + '/' + other],
    ['chat', 'gugu-beta://chat/' + key + '/message/' + other],
    ['chat', 'gugu://project/' + key],
    ['session', 'gugu://session/claude-session'],
    ['session', 'session:11111111'],
    ['chat', 'msg:' + other],
    ['msg', 'msg:22222222'],
  ])('recognizes %s and preserves casing, escapes and adjacent punctuation in %s', (kind, href) => {
    const source = '见 ' + href + '。'
    const [match] = linkPillReferences(source, key)
    expect(match?.target.kind).toBe(kind)
    expect(source.slice(match?.start, match?.end)).toBe(href)
  })

  it('recognizes the explicit and autolink spellings without replacing their labels or delimiters', () => {
    const href = 'gugu-chat://' + key
    const source = '[Group](' + href + ') <' + href + '>'
    expect(linkPillReferences(source).map(ref => source.slice(ref.start, ref.end))).toEqual(source.split(' '))
  })

  it('leaves ordinary and unsupported schemes, embedded paths, code and unscoped short messages in plain text', () => {
    const source = 'one@example.com https://example.com/gugu https://example.com/?link=gugu://session/abc gugu-widget://xyz ' +
      'gugu://app/hello gugu-chat://not-an-id session:11111111 msg:' + other + ' ' + String.fromCharCode(96) +
      'gugu-chat://' + key + String.fromCharCode(96)
    expect(linkPillReferences(source)).toEqual([])
  })

  it('does not make short references inside a file fragment separate links', () => {
    const href = 'gugu-file://' + key + '#ref=msg:' + other
    expect(linkPillReferences(href, key).map(ref => ref.href)).toEqual([href])
  })
})
