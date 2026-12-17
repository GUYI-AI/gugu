import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { expect, test } from 'vitest'

// The bell hears of a phone agent's failure or wait only from the row its host appends when that happens. Each host has one
// function that puts an agent into an error or a wait and appends that row (Android `enterAttention` in
// apps/mobile/runtime/phone-attention.mjs, iOS `GuguIOSBackendStore.enterAttention`). Any other write of those statuses
// would mark the agent unread with nothing in the bell: two paths did exactly that (a turn interrupted by a restart, an iOS
// turn that failed to start).
const runtime = fileURLToPath(new URL('../../../apps/mobile/runtime', import.meta.url))
const iosHost = fileURLToPath(new URL('../../../apps/mobile/ios/Host', import.meta.url))
const lines = (dir: string, file: string) => readFileSync(join(dir, file), 'utf8').split('\n').map((line, index) => [`${file}:${index + 1}`, line] as const)

test('on Android only enterAttention sets a phone agent to error or needs_user', () => {
  const writers = readdirSync(runtime).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs') && name !== 'phone-attention.mjs')
    .flatMap(name => lines(runtime, name))
    .filter(([, line]) => [...line.matchAll(/\bagent\.status\s*=(?!=)([^;\n]*)/g)].some(([, value]) => /'(error|needs_user)'/.test(value)))
  expect(writers.map(([at]) => at)).toEqual([])
})

test('on iOS only the backend store\'s enterAttention sets a phone agent to error or needs_user', () => {
  const writers = readdirSync(iosHost).filter(name => name.endsWith('.swift')).flatMap(name => lines(iosHost, name))
    .filter(([, line]) => /updateActiveAgent\(|update\("agents"|agents\[/.test(line))
    .filter(([, line]) => [...line.matchAll(/\["status"\]\s*=(?!=)([^;}\n]*)/g)].some(([, value]) => /"(error|needs_user)"/.test(value)))
  expect(writers.map(([at]) => at)).toEqual([])
})
