import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The bell hears of a phone agent's failure or wait only from the row its host appends when that happens. Each host has one
// function that puts an agent into an error or a wait and appends that row (Android `enterAttention` in phone-attention.mjs,
// iOS `GuguIOSBackendStore.enterAttention`). Any other write of those statuses would mark the agent unread with nothing
// in the bell: two paths did exactly that (a turn interrupted by a restart, an iOS turn that failed to start).
const here = dirname(fileURLToPath(import.meta.url))
const lines = (dir, file) => readFileSync(join(dir, file), 'utf8').split('\n').map((line, index) => [`${file}:${index + 1}`, line])

test('on Android only enterAttention sets an agent to error or needs_user', () => {
  const writers = readdirSync(here).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs') && name !== 'phone-attention.mjs')
    .flatMap(name => lines(here, name))
    .filter(([, line]) => [...line.matchAll(/\bagent\.status\s*=(?!=)([^;\n]*)/g)].some(([, value]) => /'(error|needs_user)'/.test(value)))
  assert.deepEqual(writers.map(([at]) => at), [])
})

test('on iOS only the backend store\'s enterAttention sets an agent to error or needs_user', () => {
  const host = join(here, '../ios/Host')
  const writers = readdirSync(host).filter(name => name.endsWith('.swift')).flatMap(name => lines(host, name))
    .filter(([, line]) => /updateActiveAgent\(|update\("agents"|agents\[/.test(line))
    .filter(([, line]) => [...line.matchAll(/\["status"\]\s*=(?!=)([^;}\n]*)/g)].some(([, value]) => /"(error|needs_user)"/.test(value)))
  assert.deepEqual(writers.map(([at]) => at), [])
})
