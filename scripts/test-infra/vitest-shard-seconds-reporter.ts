// Rewrites unit-shard-seconds.json (the weights of vitest-duration-sequencer.ts) from one full unit run:
//
//   GUGU_SHARD_SECONDS_OUT=scripts/test-infra/unit-shard-seconds.json pnpm exec vitest run \
//     --project gugu --project session-packages --project session-main --project session-chat-ui \
//     --reporter=default --reporter=./scripts/test-infra/vitest-shard-seconds-reporter.ts
//
// A file weighs the worker time it took: environment, harness, import (collect), setup files and tests, from
// TestModule.diagnostic(). Only the ratios matter, so any machine works if the whole run comes from it.
// Files under MIN_SECONDS are left out and weigh the mean of the left-out files, which keeps the list short
// without moving the balance (on dev 4a151f76d2: 464 of 1,122 files listed, shards within 8 worker-seconds).
import { writeFileSync } from 'node:fs'
import type { Reporter, TestModule, Vitest } from 'vitest/node'
import { shardKey, type ShardSeconds } from './vitest-duration-sequencer'

const MIN_SECONDS = 1

export function shardSeconds(measured: Record<string, number>): ShardSeconds {
  const listed = Object.entries(measured).filter(([, value]) => value >= MIN_SECONDS)
  const rest = Object.values(measured).filter((value) => value < MIN_SECONDS)
  const round = (value: number) => Math.round(value * 10) / 10
  return {
    defaultSeconds: rest.length ? Math.round((rest.reduce((sum, value) => sum + value, 0) / rest.length) * 100) / 100 : 0,
    seconds: Object.fromEntries(listed.map(([key, value]) => [key, round(value)]).sort(([a], [b]) => (a < b ? -1 : 1))),
  }
}

export default class ShardSecondsReporter implements Reporter {
  private root = ''
  private readonly measured: Record<string, number> = {}

  onInit(vitest: Vitest): void {
    this.root = vitest.config.root
  }

  onTestModuleEnd(module: TestModule): void {
    const d = module.diagnostic()
    const ms = d.environmentSetupDuration + d.prepareDuration + d.collectDuration + d.setupDuration + d.duration
    this.measured[shardKey(this.root, module.project.name, module.moduleId)] = ms / 1000
  }

  onTestRunEnd(): void {
    const out = process.env.GUGU_SHARD_SECONDS_OUT
    if (out) writeFileSync(out, JSON.stringify(shardSeconds(this.measured), null, 2) + '\n')
  }
}
