import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BaseSequencer, type TestSpecification, type Vitest } from 'vitest/node'
import {
  BROWSER_SECONDS_FILE, DurationSequencer, SHARD_SECONDS_FILE, UNIT_PROJECTS, packByDuration, shardKey, type ShardSeconds,
} from '../../../scripts/test-infra/vitest-duration-sequencer'
import { shardSeconds } from '../../../scripts/test-infra/vitest-shard-seconds-reporter'

const root = mkdtempSync(join(tmpdir(), 'duration-shards-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const weights: ShardSeconds = {
  defaultSeconds: 0.5,
  seconds: { 'gugu:tests/a.test.ts': 9, 'gugu:tests/b.test.ts': 7, 'session-main:x/c.test.ts': 5, 'gugu:tests/d.test.ts': 4 },
}
mkdirSync(join(root, 'scripts/test-infra'), { recursive: true })
writeFileSync(join(root, SHARD_SECONDS_FILE), JSON.stringify(weights))

const spec = (project: string, path: string) => ({ project: { name: project }, moduleId: join(root, path) }) as unknown as TestSpecification
const specs = [
  spec('gugu', 'tests/a.test.ts'), spec('gugu', 'tests/b.test.ts'), spec('session-main', 'x/c.test.ts'),
  spec('gugu', 'tests/d.test.ts'), ...Array.from({ length: 8 }, (_, i) => spec('session-packages', `p/new${i}.test.ts`)),
]
const ctx = (index: number, count: number) => ({ config: { root, shard: { index, count } } }) as unknown as Vitest
const shardOf = (index: number, count: number, files = specs) => new DurationSequencer(ctx(index, count)).shard(files)

describe('duration-balanced unit shards', () => {
  it('packs heaviest first onto the lightest shard, unlisted files at the default weight', () => {
    const keys = specs.map(s => shardKey(root, s.project.name, s.moduleId))
    const shards = packByDuration(keys, weights, 3)
    expect(shards.map(shard => shard[0])).toEqual(['gugu:tests/a.test.ts', 'gugu:tests/b.test.ts', 'session-main:x/c.test.ts'])
    expect(shards[2][1]).toBe('gugu:tests/d.test.ts')
    const total = (keys: string[]) => keys.reduce((sum, key) => sum + (weights.seconds[key] ?? weights.defaultSeconds), 0)
    // 9 + 7 + 5 + 4 + 8 × 0.5 = 29 seconds over three shards: within one light file of even.
    expect(shards.map(total)).toEqual([10, 9.5, 9.5])
    expect(shards.flat().sort()).toEqual([...keys].sort())
  })

  it('gives every shard process the same disjoint, complete assignment whatever the input order', async () => {
    const runs = await Promise.all([1, 2, 3].map(index => shardOf(index, 3)))
    const reversed = await Promise.all([1, 2, 3].map(index => shardOf(index, 3, [...specs].reverse())))
    const ids = (files: TestSpecification[]) => files.map(file => file.moduleId).sort()
    expect(runs.map(ids)).toEqual(reversed.map(ids))
    expect(runs.flatMap(ids).sort()).toEqual(ids(specs))
    expect(new Set(runs.flatMap(ids)).size).toBe(specs.length)
  })

  it('keeps the same file of two projects as two entries', async () => {
    const twice = [spec('gugu', 'tests/a.test.ts'), spec('session-main', 'tests/a.test.ts'), spec('gugu', 'tests/b.test.ts')]
    const runs = await Promise.all([1, 2].map(index => shardOf(index, 2, twice)))
    expect(runs.flat()).toHaveLength(3)
  })

  it("leaves any run with another project to vitest's own split", async () => {
    const mixed = [...specs, spec('session-browser-chromium', 'b/e.test.ts')]
    for (const index of [1, 2, 3]) {
      expect(await shardOf(index, 3, mixed)).toEqual(await new BaseSequencer(ctx(index, 3)).shard(mixed))
    }
  })

  it('writes short weights from a full run: files under one second weigh their mean', () => {
    expect(shardSeconds({ 'gugu:b.test.ts': 2.345, 'gugu:a.test.ts': 1, 'gugu:c.test.ts': 0.2, 'gugu:d.test.ts': 0.4 })).toEqual({
      defaultSeconds: 0.3, seconds: { 'gugu:a.test.ts': 1, 'gugu:b.test.ts': 2.3 },
    })
  })

  it('ships weights only for the unit projects, in the shape the sequencer reads', () => {
    const shipped = JSON.parse(readFileSync(SHARD_SECONDS_FILE, 'utf8')) as ShardSeconds
    expect(shipped.defaultSeconds).toBeGreaterThan(0)
    expect(shipped.defaultSeconds).toBeLessThan(1)
    const entries = Object.entries(shipped.seconds)
    expect(entries.length).toBeGreaterThan(100)
    for (const [key, value] of entries) {
      expect(UNIT_PROJECTS).toContain(key.slice(0, key.indexOf(':')))
      expect(value).toBeGreaterThanOrEqual(1)
    }
    expect(Object.keys(shipped.seconds)).toEqual(Object.keys(shipped.seconds).sort())
  })
})

it('splits session browser instances by browser costs and covers every file once across all CI groups', async () => {
  const main = 'session-browser-chromium'
  const isolated = 'session-browser-isolated.test.ts'
  const browser = [
    spec(main, 'big.test.ts'), spec(isolated, 'isolated.test.ts'),
    ...Array.from({ length: 46 }, (_, i) => spec(main, `new${i}.test.ts`)),
  ]
  writeFileSync(join(root, BROWSER_SECONDS_FILE), JSON.stringify({
    defaultSeconds: 1, seconds: { [main + ':big.test.ts']: 30, [isolated + ':isolated.test.ts']: 20 },
  }))
  const runs = await Promise.all(Array.from({ length: 16 }, (_, i) =>
    shardOf(i + 1, 16, i % 2 ? [...browser].reverse() : browser)))
  expect(runs[0]).toEqual([browser[0]])
  expect(runs[1]).toEqual([browser[1]])
  expect(runs.flat().map(s => s.moduleId).sort()).toEqual(browser.map(s => s.moduleId).sort())
})

it('ships positive session browser weights with a nonzero cost for new files', () => {
  const shipped = JSON.parse(readFileSync(BROWSER_SECONDS_FILE, 'utf8')) as ShardSeconds
  expect(shipped.defaultSeconds).toBeGreaterThan(0)
  expect(Object.keys(shipped.seconds).length).toBeGreaterThan(0)
  for (const [key, value] of Object.entries(shipped.seconds)) {
    expect(key).toMatch(/^session-browser-[^:]+:/)
    expect(value).toBeGreaterThan(shipped.defaultSeconds)
  }
})
