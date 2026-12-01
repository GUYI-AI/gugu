// gugu-dev#1865: a folder file's link carries the stamp of its content as read (`?stamp=`), opaque and exact; `?v=` names a
// snapshot; a position (`#…`) is let be.
import { describe, expect, it } from 'vitest'
import { groupFileLink, parseGroupFileLink } from '../../../../packages/core/src/shared/ui/guguLink'

const ID = '0d000000-0000-4000-8000-000000000001'
describe('gugu-file links carry a stamp', () => {
  it('writes and reads the stamp exactly, microseconds and offset kept', () => {
    const stamp = '2026-11-30T14:11:20.503016+00:00'
    const link = groupFileLink(ID, { stamp })
    expect(link).toBe(`gugu-file://${ID}?stamp=${encodeURIComponent(stamp)}`)
    expect(parseGroupFileLink(link)).toEqual({ itemId: ID, stamp })
  })
  it('a version and a place are kept beside it; a link with neither is the file as it is now', () => {
    expect(parseGroupFileLink(groupFileLink(ID, { version: 3, at: { slide: '2' } }))).toEqual({ itemId: ID, version: 3, at: { slide: '2' } })
    expect(parseGroupFileLink(`gugu-file://${ID}`)).toEqual({ itemId: ID })
  })
})
