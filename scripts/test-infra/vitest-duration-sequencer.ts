// @@@duration-shards — `--shard=i/N` over unit or session browser projects splits the files by measured duration, not by count.
//
// vitest's own split (BaseSequencer.shard) sorts files by a hash of their path and cuts equal file counts. Per-file
// cost varies more than a hundredfold, so equal counts are not equal work: on dev 4a151f76d2 a 3-way hash split
// gives the slowest shard 526 worker-seconds and the fastest 430. Here every shard packs the same file list
// heaviest first onto the lightest shard (longest-processing-time packing). Unlisted files weigh defaultSeconds.
// Each process derives the same assignment, so the shards stay disjoint and together run every file.
// Refresh browser weights from one green full CI run (initially 53176650325). Add total import seconds / file
// count to each file's test time. List files with >=8s of tests and use the mean of the remainder as the default.
// Keep mixed runs on vitest's split. Refresh unit weights with vitest-shard-seconds-reporter.ts.
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

export const UNIT_PROJECTS: readonly string[] = ['gugu', 'session-packages', 'session-main', 'session-chat-ui']
export const SHARD_SECONDS_FILE = 'scripts/test-infra/unit-shard-seconds.json'
export const BROWSER_SECONDS_FILE = 'scripts/test-infra/browser-shard-seconds.json'

export type ShardSeconds = { defaultSeconds: number; seconds: Record<string, number> }

/** `project:path/from/root` — the key both weight files use. */
export function shardKey(root: string, project: string, moduleId: string): string {
  return `${project}:${relative(root, moduleId).split('\\').join('/')}`
}

/** For each of `count` shards, the keys it runs: heaviest key first onto the lightest shard, ties to the lower index. */
export function packByDuration(keys: readonly string[], weights: ShardSeconds, count: number): string[][] {
  const weightOf = (key: string) => weights.seconds[key] ?? weights.defaultSeconds
  const shards = Array.from({ length: count }, () => ({ total: 0, keys: [] as string[] }))
  const ordered = [...new Set(keys)].sort((a, b) => weightOf(b) - weightOf(a) || (a < b ? -1 : a > b ? 1 : 0))
  for (const key of ordered) {
    let lightest = shards[0]
    for (const shard of shards) if (shard.total < lightest.total) lightest = shard
    lightest.keys.push(key)
    lightest.total += weightOf(key)
  }
  return shards.map((shard) => shard.keys)
}

export class DurationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config
    if (!shard) return super.shard(files)
    // The browser instances include isolated pages with a filename in place of the chromium suffix.
    const browser = files.every(({ project }) => project.name.startsWith('session-browser-'))
    if (!browser && !files.every(({ project }) => UNIT_PROJECTS.includes(project.name))) return super.shard(files)
    const file = browser ? BROWSER_SECONDS_FILE : SHARD_SECONDS_FILE
    const weights = JSON.parse(readFileSync(resolve(root, file), 'utf8')) as ShardSeconds
    const keyOf = (spec: TestSpecification) => shardKey(root, spec.project.name, spec.moduleId)
    const mine = new Set(packByDuration(files.map(keyOf), weights, shard.count)[shard.index - 1])
    return files.filter((spec) => mine.has(keyOf(spec)))
  }
}
