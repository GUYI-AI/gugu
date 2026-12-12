// @@@duration-shards — `--shard=i/N` over the four unit projects splits the files by measured duration, not by count.
//
// vitest's own split (BaseSequencer.shard) sorts files by a hash of their path and cuts equal file counts. Per-file
// cost varies more than a hundredfold, so equal counts are not equal work: on dev 4a151f76d2 a 3-way hash split
// gives the slowest shard 526 worker-seconds and the fastest 430. Here every shard packs the same file list
// heaviest first onto the currently lightest shard (longest-processing-time packing), with the seconds in
// unit-shard-seconds.json; files it does not list weigh its `defaultSeconds`. Each shard process derives the same
// assignment from the same list, so the shards stay disjoint and together run every file.
// A run that includes any other project (session-browser's shard groups, the Mac session job) keeps vitest's split.
// Refresh the weights with vitest-shard-seconds-reporter.ts when the shards drift apart (see its header).
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

export const UNIT_PROJECTS: readonly string[] = ['gugu', 'session-packages', 'session-main', 'session-chat-ui']
export const SHARD_SECONDS_FILE = 'scripts/test-infra/unit-shard-seconds.json'

export type ShardSeconds = { defaultSeconds: number; seconds: Record<string, number> }

/** `project:path/from/root` — the key unit-shard-seconds.json uses. */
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
    if (!shard || !files.every((spec) => UNIT_PROJECTS.includes(spec.project.name))) return super.shard(files)
    const weights = JSON.parse(readFileSync(resolve(root, SHARD_SECONDS_FILE), 'utf8')) as ShardSeconds
    const keyOf = (spec: TestSpecification) => shardKey(root, spec.project.name, spec.moduleId)
    const mine = new Set(packByDuration(files.map(keyOf), weights, shard.count)[shard.index - 1])
    return files.filter((spec) => mine.has(keyOf(spec)))
  }
}
