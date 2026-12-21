import { describe, expect, it, vi } from 'vitest'
import {
  affected,
  ruleBackup,
  exposure,
  block,
  changeRule,
  emptyDraft,
  execute,
  freeze,
  messageKey,
  needsNumber,
  plan,
  reversible,
  type FileInfo,
  type Result,
  type Row,
  type Target,
} from './batch'

const g: Target = { id: 'g1', name: '研发', key: 'group', role: 'owner' }
const h: Target = { ...g, id: 'g2', name: '归档' }
const agent: Target = {
  id: 'a',
  name: '校验',
  key: 'agent',
  groups: ['g1', 'g2'],
  status: 'idle',
  device: 'd',
  engine: 'e',
}
const draft = { ...emptyDraft(), text: '复核后归档' }
const snapshot = { g1: { rules: '保留' }, g2: { rules: '' } }
const files: FileInfo[] = ['a', 'b', 'c'].map((id, i) => ({
  id,
  path: i === 2 ? 'README.md' : 'same.zip',
  locked: i === 1 ? '只读' : '',
  revision: 'rev',
  created: '2020-11-30',
  size: 200,
}))
const work = () => plan('replace', [g, h], snapshot, draft, [], new Set(), 0)

describe('batch planning', () => {
  it('appends complete paragraphs once, not partial matches', () => {
    expect(changeRule('one\r\ntwo\r\nthree', 'one\ntwo', false).skip).toBeTruthy()
    expect(changeRule('one two', 'two', false).after).toBe('one two\n\ntwo')
    expect(changeRule('a', '  ', true).skip).toBeTruthy()
    expect(changeRule('test', ' test ', true).skip).toBeTruthy()
    expect(needsNumber('replace')).toBe(true)
    expect(needsNumber('append')).toBe(false)
  })
  it('keeps the original per group including an empty rule when restoring', () => {
    const rows = work()
    const inverse = rows.flatMap((r) => reversible({ ...r, status: 'done', detail: '' }))
    expect(inverse.map((r) => r.action)).toEqual(
      ['保留', ''].map((after) => ({ kind: 'rule', before: draft.text, after })),
    )
    expect(reversible({ ...rows[0], status: 'unknown', detail: '' })).toEqual([])
    expect(affected(plan('append', [g, { ...h, role: 'member' }], {}, draft, [], new Set(), 0))).toEqual([])
  })
  it('keeps same names distinct and excludes protected files, age and extension mismatches', () => {
    const rows = plan(
      'files',
      [g, h],
      { g1: { files }, g2: { files } },
      { ...draft, extension: '.ZiP' },
      [],
      new Set(),
      Date.parse('2024-01-01'),
    )
    expect(rows).toHaveLength(4)
    expect(affected(freeze(rows, new Set(['g1/a']))).map((r) => r.key)).toEqual(['g2/a'])
    expect(
      affected(plan('files', [g], { g1: { files } }, { ...draft, age: 30 }, [], new Set(), Date.parse('2020-12-01'))),
    ).toEqual([])
  })
  it('requires a named member for each addressed group and skips attempted messages', () => {
    const input = { ...draft, text: '{群名} 由{负责人}负责', notify: true, mentions: { g1: agent.id, g2: 'gone' } }
    const planned = (sent = new Set<string>()) => plan('groups', [g, h], {}, input, [agent], sent, 0)
    const body = '@校验 研发 由校验负责'
    expect(affected(planned()).map((r) => r.action)).toEqual([
      { kind: 'message', body, mention: agent.id, nonce: '' },
    ])
    expect(affected(planned(new Set([messageKey(g, body, agent.id)])))).toEqual([])
  })
  it('deduplicates agents, freezes UUIDs across retries and never reverses a message', () => {
    const rows = plan('agents', [agent, agent], {}, { ...draft, text: '{Agent名} 汇报' }, [], new Set(), 0)
    expect(rows).toHaveLength(1)
    const [frozen] = freeze(rows, new Set())
    expect(frozen.action).toMatchObject({ body: '校验 汇报', nonce: expect.stringMatching(/^[\da-f-]{36}$/) })
    expect(freeze([frozen], new Set())).toEqual([frozen])
    expect(reversible({ ...frozen, status: 'done', detail: '' })).toEqual([])
  })
  it('blocks unfiltered deletion and exports only affected original rules', () => {
    expect(plan('files', [g], { g1: { files } }, draft, [], new Set(), Date.now())).toHaveLength(0)
    const [a, b] = work()
    expect(JSON.parse(ruleBackup([a, { ...b, skip: 'excluded' }])).groups).toEqual([
      { id: 'g1', name: '研发', group_prompt: '保留' },
    ])
  })
  it('counts listeners across groups once and does not call a missing roster zero', () => {
    const rows = plan(
      'groups',
      [
        { ...g, listeners: ['a', 'b'] },
        { ...h, listeners: ['a'] },
      ],
      {},
      draft,
      [],
      new Set(),
      0,
    )
    expect(exposure(rows)).toEqual({ count: 2, missing: 0 })
    expect(exposure(plan('groups', [g], {}, draft, [], new Set(), 0)).missing).toBe(1)
  })
  it('guards busy devices, existing changes and unavailable per-host models', () => {
    expect(block('models', { ...agent, status: 'working' })).toBeTruthy()
    const old = { source: 'default' } as const,
      newModel = { source: 'byok', modelId: 'B' } as const
    const candidates = (pending: boolean, supported: boolean) =>
      affected(
        plan(
          'models',
          [agent],
          { a: { models: { current: old, pending, choices: supported ? [{ label: 'B', model: newModel }] : [] } } },
          { ...draft, goals: { e: 'byok:B' } },
          [],
          new Set(),
          0,
        ),
      )
    expect(candidates(true, true)).toHaveLength(0)
    expect(candidates(false, false)).toHaveLength(0)
    expect(candidates(false, true)[0].action).toMatchObject({
      before: old,
      after: newModel,
      engine: 'e',
      device: 'd',
    })
  })
  it('stops before another item and never replays duplicate keys', async () => {
    const [a, b] = work()
    const write = vi.fn(async (_r: Row) => ({ status: 'done' as const, detail: 'ok' }))
    const steps: Result[] = []
    await execute(
      { current: () => true, write, read: async () => ({}) },
      [a, a, b],
      (r) => steps.push(r),
      () => steps.length > 0,
    )
    expect(write).toHaveBeenCalledTimes(1)
    expect(steps.map((r) => r.status)).toEqual(['done', 'skipped'])
  })
  it('treats a missing receipt as unknown and stops on account change', async () => {
    const steps: Result[] = []
    await execute(
      {
        current: () => !steps.length,
        write: async () => {
          throw new Error('no response')
        },
        read: async () => ({}),
      },
      work(),
      (r) => steps.push(r),
      () => false,
    )
    expect(steps.map((r) => r.status)).toEqual(['unknown', 'skipped'])
  })
})
