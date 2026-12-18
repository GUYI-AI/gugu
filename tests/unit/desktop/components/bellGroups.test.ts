import { describe, expect, it } from 'vitest'
import type { NotificationEntry } from '@/lib/notification-center'
import { bellItems, GROUP_WINDOW_MS } from '../../../../apps/desktop/src/components/needsYou/bellGroups'

const T = Date.UTC(2026, 11, 18, 4, 27)
const error = (key: string, at: number): NotificationEntry => ({ key, kind: 'agent', title: key, at, read: false, tone: 'error', agent: { deviceId: 'd', sessionId: key } })
const wait = (key: string, at: number): NotificationEntry => ({ ...error(key, at), tone: 'needs_user' })
const shape = (items: ReturnType<typeof bellItems>) => items.map(item => item.kind === 'group' ? `group[${item.entries.map(entry => entry.key).join(',')}]` : `${item.member ? '  ' : ''}${item.entry.key}`)

describe('bell error groups (@@@bell-error-groups)', () => {
  it('folds two or more agent errors within the window into one line at the newest one; a wait between them is not folded', () => {
    const shown = [error('a', T), wait('w', T - 10_000), error('b', T - 20_000), error('c', T - GROUP_WINDOW_MS), error('old', T - GROUP_WINDOW_MS - 1)]
    expect(shape(bellItems(shown, new Set()))).toEqual(['group[a,b,c]', 'w', 'old'])
  })
  it('a lone error stays a line of its own', () => {
    expect(shape(bellItems([error('a', T), error('b', T - GROUP_WINDOW_MS - 1)], new Set()))).toEqual(['a', 'b'])
  })
  it('an open group draws its members under it', () => {
    const shown = [error('a', T), error('b', T - 1000), wait('w', T - 5 * GROUP_WINDOW_MS)]
    expect(shape(bellItems(shown, new Set(['group:b'])))).toEqual(['group[a,b]', '  a', '  b', 'w'])
  })
  it('an open group stays open when a newer error joins it', () => {
    const before = bellItems([error('a', T), error('b', T - 1000)], new Set())
    const group = before[0]!
    expect(group.kind).toBe('group')
    const open = new Set([group.kind === 'group' ? group.key : ''])
    const after = bellItems([error('n', T + 30_000), error('a', T), error('b', T - 1000)], open)
    expect(shape(after)).toEqual(['group[n,a,b]', '  n', '  a', '  b'])
  })
  it('an error with no time is never folded', () => {
    expect(shape(bellItems([error('a', 0), error('b', 0)], new Set()))).toEqual(['a', 'b'])
  })
})
