import { describe, expect, it } from 'vitest'
import { menuLayout } from '../../../apps/desktop/src/session/shared/menu-table'
import { contentMenuLayout } from '../../../apps/desktop/src/session/shared/content-context-menu'

/** @@@menu-order: a row that says fold is under 更多 however short the menu; destructive rows last of 更多. */
type Row = { id: string; fold?: true; danger?: boolean }

describe('one menu rule', () => {
  it('a short menu still folds its rare rows, destructive last', () => {
    const { top, more } = menuLayout<Row>([{ id: 'open' }, { id: 'delete', fold: true, danger: true }, { id: 'rename', fold: true }])
    expect(top.map((row) => row.id)).toEqual(['open'])
    expect(more.map((row) => row.id)).toEqual(['rename', 'delete'])
  })

  it('a content menu (a file\'s) is laid out by the same rule', () => {
    const { top, more } = contentMenuLayout([
      { id: 'quote-file', label: 'Quote File' },
      { id: 'copy-url', label: 'Copy gugu URL', fold: true },
      { id: 'send-url', label: 'Copy URL & send to…', fold: true },
    ])
    expect(top.map((row) => row.type === 'separator' ? '—' : row.id)).toEqual(['quote-file'])
    expect(more.map((row) => row.id)).toEqual(['copy-url', 'send-url'])
  })

  it('a menu with no fold row is drawn as given', () => {
    expect(menuLayout<Row>([{ id: 'a' }, { id: 'b' }])).toEqual({ top: [{ id: 'a' }, { id: 'b' }], more: [] })
  })
})
