#!/usr/bin/env node
/**
 * Every Swift test of the iPhone App, on macOS with the selected Xcode.
 *
 *   node scripts/test/ios.mts               host programs and Swift packages; no simulator or account
 *   node scripts/test/ios.mts --simulator   also the HostValidation suites, on a simulator of its own
 *
 * Each `apps/mobile/ios/<Name>Tests/` folder is one program, built with the host sources and run as
 * `<program> <fresh folder> <built agent.js>`, with the folder also in GUGU_OWNER_TEST_ROOT. A new folder
 * is picked up by itself. IOS_TEST_JOBS sets how many build and run at once.
 */
import { execFileSync, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'

const ios = 'apps/mobile/ios'
const asset = path.resolve(`${ios}/App/App/HostRuntime/agent.js`)
// Spelled as the system spells it, not resolved: Swift drops a path's /private only once it exists, so a root
// given with it names two different places before and after the test creates it.
const work = mkdtempSync(path.join(tmpdir(), 'gugu-ios-tests-'))
const jobs = Number(process.env.IOS_TEST_JOBS) || Math.max(1, Math.floor(availableParallelism() / 4))

const swiftFiles = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.swift')).map(file => path.join(dir, file))
/** The App's own sources that build on a Mac, without what only the App target links. */
const hostSources = ['Host', 'OwnerSession', 'PushNotifications', 'AccountClosure', 'FileSave', 'CalendarBridge']
  .flatMap(dir => swiftFiles(`${ios}/${dir}`))
  .filter(file => !file.endsWith('Package.swift') && !file.includes('Tests')
    && !/^import (Capacitor|UIKit|UserNotifications|EventKit|GuguPhoneCalendar)/m.test(readFileSync(file, 'utf8')))

/** Runs one command into `log`. */
function run(log: string, command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
  const out = openSync(log, 'a')
  const child = spawn(command, args, { stdio: ['ignore', out, out], env: { ...process.env, ...env }, timeout: 20 * 60_000, killSignal: 'SIGKILL' })
  closeSync(out)
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(`${command} ended with ${signal ?? `code ${code}`}`))
    })
  })
}

const failed: string[] = []
type Test = { name: string; body: (log: string, root: string) => Promise<void> }

async function runTest({ name, body }: Test): Promise<void> {
  const log = path.join(work, `${name}.log`), root = path.join(work, name), started = Date.now()
  mkdirSync(root)
  const seconds = () => `${Math.round((Date.now() - started) / 1000)}s`
  try {
    await body(log, root)
    console.log(`ok    ${name} ${seconds()}`)
  } catch (error) {
    failed.push(name)
    const tail = existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(-40).join('\n') : ''
    console.log(`FAIL  ${name} ${seconds()}: ${(error as Error).message}\n${tail}`)
  }
}

const programs: Test[] = readdirSync(ios).filter(name => name.endsWith('Tests')).map(name => ({ name, body: async (log, root) => {
  const sources = [...hostSources, ...swiftFiles(`${ios}/${name}`)]
  const library = sources.some(file => /^@main\b/m.test(readFileSync(file, 'utf8'))) ? ['-parse-as-library'] : []
  const binary = path.join(work, `${name}.bin`)
  await run(log, 'xcrun', ['swiftc', ...library, ...sources, '-o', binary])
  await run(log, binary, [root, asset], { GUGU_OWNER_TEST_ROOT: root })
} }))

const packages: Test[] = readdirSync(ios)
  .filter(name => existsSync(`${ios}/${name}/Package.swift`) && existsSync(`${ios}/${name}/Tests`))
  .map(name => ({ name: `${name} package`, body: (log, root) => run(log, 'xcrun', ['swift', 'test', '--package-path', `${ios}/${name}`, '--scratch-path', root]) }))

const SIMULATOR = 'gugu-ios-tests-'

/** A cancelled or killed run leaves its simulator booted. Each is named after the process that made it. */
function deleteAbandonedSimulators(): void {
  const listed = execFileSync('xcrun', ['simctl', 'list', 'devices', '--json'], { encoding: 'utf8' })
  const { devices } = JSON.parse(listed) as { devices: Record<string, { name: string; udid: string }[]> }
  for (const { name, udid } of Object.values(devices).flat()) {
    if (!name.startsWith(SIMULATOR)) continue
    try {
      process.kill(Number(name.slice(SIMULATOR.length)), 0)
    } catch {
      execFileSync('xcrun', ['simctl', 'delete', udid], { stdio: 'inherit' })
    }
  }
}

/** The XCTest suites run inside the built App. */
async function simulatorSuites(log: string): Promise<void> {
  // A tier in the environment changes the App's bundle id, which the suites check.
  const env = { GUGU_TIER: undefined }
  await run(log, 'pnpm', ['cap:sync:ios'], env)
  deleteAbandonedSimulators()
  const udid = execFileSync('xcrun', ['simctl', 'create', `${SIMULATOR}${process.pid}`, 'iPhone 17'], { encoding: 'utf8' }).trim()
  try {
    await run(log, 'xcrun', ['simctl', 'bootstatus', udid, '-b'])
    await run(log, 'xcodebuild', ['-project', `${ios}/App/App.xcodeproj`, '-scheme', 'IOSHostValidation', '-destination', `id=${udid}`,
      '-derivedDataPath', path.join(work, 'derived-data'), 'CODE_SIGN_IDENTITY=-', 'test'],
    // The suites refuse to run on a simulator other than the one named here.
    { ...env, TEST_RUNNER_GUGU_D_EXPECTED_SIMULATOR_UDID: udid })
  } finally {
    await run(log, 'xcrun', ['simctl', 'delete', udid])
  }
}

try {
  execFileSync(process.execPath, ['scripts/build/build-ios-agent.mjs'], { stdio: 'inherit' })
  const queue = [...programs, ...packages]
  console.log(`${queue.length} Swift tests, ${jobs} at a time`)
  await Promise.all(Array.from({ length: jobs }, async () => { for (let test = queue.shift(); test; test = queue.shift()) await runTest(test) }))
  if (process.argv.includes('--simulator')) await runTest({ name: 'HostValidation', body: simulatorSuites })
} finally {
  rmSync(work, { recursive: true, force: true })
}
if (failed.length) {
  console.log(`${failed.length} failed: ${failed.join(', ')}`)
  process.exitCode = 1
}
