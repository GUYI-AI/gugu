import { describe, expect, it } from 'vitest'
import type { NotificationEntry } from '@/lib/notification-center'
import { bellItems, GROUP_WINDOW_MS, readOnOpen } from '../../../../apps/desktop/src/components/needsYou/bellGroups'

const T = Date.UTC(2026, 11, 18, 4, 27)
const error = (key: string, at: number): NotificationEntry => ({ key, kind: 'agent', title: key, at, read: false, tone: 'error', agent: { deviceId: 'd', sessionId: key } })
const wait = (key: string, at: number): NotificationEntry => ({ ...error(key, at), tone: 'needs_user' })
const of = (agent: string, key: string, at: number): NotificationEntry => ({ ...error(key, at), agent: { userId: agent, deviceId: 'd', sessionId: key } })
const times = (folded?: NotificationEntry[]) => folded?.length ? ` x${folded.length + 1}` : ''
const shape = (items: ReturnType<typeof bellItems>) => items.map(item => item.kind === 'group'
  ? `group[${item.entries.map(entry => entry.key).join(',')}] ${item.agents.length} agents`
  : `${item.member ? '  ' : ''}${item.entry.key}${times(item.folded)}`)

describe('bell error groups (@@@bell-error-groups)', () => {
  it('folds two or more agent errors within the window into one line at the newest one; a wait between them is not folded', () => {
    const shown = [error('a', T), wait('w', T - 10_000), error('b', T - 20_000), error('c', T - GROUP_WINDOW_MS), error('old', T - GROUP_WINDOW_MS - 1)]
    expect(shape(bellItems(shown, new Set()))).toEqual(['group[a,b,c] 3 agents', 'w', 'old'])
  })
  it('a lone error stays a line of its own', () => {
    expect(shape(bellItems([error('a', T), error('b', T - GROUP_WINDOW_MS - 1)], new Set()))).toEqual(['a', 'b'])
  })
  it('an open group draws its members under it', () => {
    const shown = [error('a', T), error('b', T - 1000), wait('w', T - 5 * GROUP_WINDOW_MS)]
    expect(shape(bellItems(shown, new Set(['group:b'])))).toEqual(['group[a,b] 2 agents', '  a', '  b', 'w'])
  })
  it('an open group stays open when a newer error joins it', () => {
    const before = bellItems([error('a', T), error('b', T - 1000)], new Set())
    const group = before[0]!
    expect(group.kind).toBe('group')
    const open = new Set([group.kind === 'group' ? group.key : ''])
    const after = bellItems([error('n', T + 30_000), error('a', T), error('b', T - 1000)], open)
    expect(shape(after)).toEqual(['group[n,a,b] 3 agents', '  n', '  a', '  b'])
  })
  it('an error with no time is never folded', () => {
    expect(shape(bellItems([error('a', 0), error('b', 0)], new Set()))).toEqual(['a', 'b'])
  })
  it('one agent failing again and again is one line, its newest, with how many times; not a group (shuxue 12-19)', () => {
    const shown = [of('air', 'a4', T), of('air', 'a3', T - 40_000), of('air', 'a2', T - 80_000), of('air', 'a1', T - 110_000)]
    expect(shape(bellItems(shown, new Set()))).toEqual(['a4 x4'])
  })
  it('one agent failing for different reasons is a line for each', () => {
    const why = (entry: NotificationEntry, detail: string) => ({ ...entry, detail })
    const shown = [why(of('air', 'a3', T), '网络断了'), why(of('air', 'a2', T - 3 * GROUP_WINDOW_MS), '登录失效了'), why(of('air', 'a1', T - 6 * GROUP_WINDOW_MS), '网络断了')]
    expect(shape(bellItems(shown, new Set()))).toEqual(['a3 x2', 'a2'])
  })
  it('a group counts agents, not errors, and draws one line per agent when open', () => {
    const shown = [of('air', 'a3', T), of('lead', 'l1', T - 10_000), of('air', 'a2', T - 20_000), of('air', 'a1', T - 30_000)]
    expect(shape(bellItems(shown, new Set(['group:a1'])))).toEqual(['group[a3,l1,a2,a1] 2 agents', '  a3 x3', '  l1'])
  })
  it('errors that name no agent are never folded together', () => {
    const bare = (key: string, at: number): NotificationEntry => ({ ...error(key, at), agent: undefined })
    expect(shape(bellItems([bare('x', T), bare('y', T - 1000)], new Set()))).toEqual(['group[x,y] 2 agents'])
  })
  it('opening an agent in a group reads only that agent; opening the group reads all of it (juma4 12-19)', () => {
    const shown = [of('air', 'a2', T), of('lead', 'l1', T - 10_000), of('air', 'a1', T - 20_000)]
    const items = bellItems(shown, new Set(['group:a1']))
    const keys = (entries: NotificationEntry[]) => entries.map(entry => entry.key)
    expect(keys(readOnOpen(items[0]!))).toEqual(['a2', 'l1', 'a1'])
    expect(keys(readOnOpen(items[1]!))).toEqual(['a2', 'a1'])
    expect(keys(readOnOpen(items[2]!))).toEqual(['l1'])
  })
  it('the same agent failing again much later is still one line, at its newest (was: only within the window)', () => {
    const shown = [of('air', 'a2', T), wait('w', T - 1000), of('air', 'a1', T - 100 * GROUP_WINDOW_MS)]
    expect(shape(bellItems(shown, new Set()))).toEqual(['a2 x2', 'w'])
  })
  it('two sessions waiting are two lines; one session waiting twice is one', () => {
    const again: NotificationEntry = { ...wait('w', T - 2000), key: 'w-earlier' }
    expect(shape(bellItems([wait('w', T), wait('v', T - 1000), again], new Set()))).toEqual(['w x2', 'v'])
  })
  it('messages not delivered in one chat are one line', () => {
    const lost = (key: string, chatId: string, at: number): NotificationEntry => ({ key, kind: 'event', chatId, title: chatId, at, read: false })
    expect(shape(bellItems([lost('m3', 'c', T), lost('n1', 'd', T - 1), lost('m1', 'c', T - GROUP_WINDOW_MS * 9)], new Set()))).toEqual(['m3 x2', 'n1'])
  })
  it('the cards of one key are one line, its newest; a card sent without a key is its own', () => {
    const card = (key: string, at: number): NotificationEntry => ({ key, kind: 'card', title: key, at, read: false })
    const shown = [card('card:agent-operation:codex@3.3', T), card('card:notice#1@2.2', T - 1), card('card:notice#1@1.1', T - 2), card('card:agent-operation:codex@0.0', T - 3)]
    expect(shape(bellItems(shown, new Set()))).toEqual(['card:agent-operation:codex@3.3 x2', 'card:notice#1@2.2', 'card:notice#1@1.1'])
  })
  it('an open group keeps its name when one of its agents fails again', () => {
    const before = [of('lead', 'l1', T - 1000), of('air', 'a1', T - 2000)]
    const open = new Set(['group:a1'])
    expect(shape(bellItems([of('air', 'a2', T), ...before], open))).toEqual(['group[a2,l1,a1] 2 agents', '  a2 x2', '  l1'])
  })

})
