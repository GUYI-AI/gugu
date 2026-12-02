import { describe, expect, it } from 'vitest'
import { guguLink, linkTargetOf, parseGuguLink } from '@gugu/core/shared/ui/guguLink'

const owner = { id: 'example', contributes: { tabs: [{ name: 'board' }] } }
const file = '11111111-1111-4111-8111-111111111111'

describe('Gugu links', () => {
  it('opens a named App tab under either build-link host while keeping the single-segment detail', () => {
    for (const scheme of ['gugu', 'gugu-beta', 'gugu-dev']) {
      const tail = '/kanban/board/card%201?view=team&gugu.chat=' + file
      expect(parseGuguLink(scheme + '://app' + tail)).toEqual(parseGuguLink(scheme + '://ext' + tail))
      expect(parseGuguLink(scheme + '://app/kanban')).toEqual({ kind: 'app-detail', extensionId: 'kanban' })
    }
    for (const raw of ['gugu-app://app/kanban/board', 'gugu-ext://app/kanban/board', 'gugu-ext://kanban/index.html',
      'gugu-app://app/index.html', 'gugu-file://app/kanban/board', 'gugu://user@app/kanban/board', 'gugu://app:443/kanban/board']) {
      expect(parseGuguLink(raw)?.kind).not.toBe('app')
    }
  })

  it('keeps the last extension query value and uses the session as its place', () => {
    const parsed = parseGuguLink('gugu-test://ext/example/board/one%20two?view=mine&view=team&gugu.chat=c&gugu.session=s')
    expect(parsed).toEqual({
      kind: 'app', extensionId: 'example', tab: 'board', path: 'one two', query: { view: 'team' }, place: { session: 's' },
    })
  })

  it('recognizes server-login links at the configured backend path', () => {
    const options = { supabaseUrl: 'https://backend.invalid/tenant/' }
    expect(parseGuguLink('https://backend.invalid/tenant/functions/v1/server-login/?code=%20sample%20', options))
      .toEqual({ kind: 'server-login', code: 'sample' })
    expect(parseGuguLink('https://backend.invalid/functions/v1/server-login/?code=sample', options)).toBeNull()
  })

  it('round-trips a file entry, version and numeric place values', () => {
    const target = linkTargetOf({ kind: 'file', file: { id: file }, version: 3, at: { line: 12, view: 'overview' } }, owner)
    expect(target).toEqual({ kind: 'file', itemId: file, version: 3, at: { line: '12', view: 'overview' } })
    expect(parseGuguLink(guguLink(target, 'gugu-test'))).toEqual(target)
  })

  it('defaults to the caller’s first tab while requiring a declared target for another app', () => {
    expect(linkTargetOf({}, owner)).toMatchObject({ kind: 'app', extensionId: 'example', tab: 'board', place: null })
    expect(() => linkTargetOf({ app: 'other' }, owner)).toThrow('tab must name its target')
    expect(() => linkTargetOf({ tab: 'unknown' }, owner)).toThrow('this App has no tab named: unknown')
  })
})
