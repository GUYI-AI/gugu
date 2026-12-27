#!/usr/bin/env node
/**
 * Every Swift test of the iPhone App, on macOS with the selected Xcode.
 *
 *   node scripts/test/ios.mts               host programs and Swift packages; no simulator or account
 *   node scripts/test/ios.mts --simulator   also the HostValidation suites, on a simulator of its own
 *
 * A new `apps/mobile/ios/<Name>Tests/main.swift` is picked up by itself and is given a fresh folder as its argument.
 * IOS_TEST_JOBS sets how many build and run at once.
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'

const ios = 'apps/mobile/ios'
const asset = path.resolve(`${ios}/App/App/HostRuntime/agent.js`)
// Spelled as the system spells it, not resolved: Swift drops a path's /private only once it exists, so a root
// given with it names two different places before and after the test creates it.
const work = mkdtempSync(path.join(tmpdir(), 'gugu-ios-tests-'))
const jobs = Number(process.env.IOS_TEST_JOBS) || Math.max(1, Math.floor(availableParallelism() / 4))

/** Arguments of the programs that take more than their folder. */
const rootThenAsset = (root: string) => [root, asset]
const assetThenRoot = (root: string) => [asset, root]
const programArguments: Record<string, (root: string) => string[]> = {
  HostBrokerPathTests: rootThenAsset,
  HostDeliveryTests: rootThenAsset,
  HostSchedulerTests: rootThenAsset,
  HostServiceTests: rootThenAsset,
  HostSourceGuardTests: rootThenAsset,
  HostContinuationAccessTests: assetThenRoot,
  HostLifecycleTests: assetThenRoot,
  HostStateTests: assetThenRoot,
  HostTimelineTests: root => [asset, root, path.join(root, 'timeline.json')],
}
/** Sources a program needs beyond the host's own. */
const extraSources: Record<string, string[]> = {
  CalendarConnectionTests: [`${ios}/CalendarBridge/GuguCalendarConnection.swift`],
}

const swiftFiles = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.swift')).map(file => path.join(dir, file))
/** The host sources that build without the App target's UI frameworks. */
const hostSources = ['Host', 'OwnerSession', 'PushNotifications', 'AccountClosure'].flatMap(dir => swiftFiles(`${ios}/${dir}`))
  .filter(file => !file.endsWith('Package.swift') && !file.includes('Tests')
    && !/^import (Capacitor|UIKit|UserNotifications|EventKit)/m.test(readFileSync(file, 'utf8')))

type Step = { env?: NodeJS.ProcessEnv; killWhen?: string }

/** Runs one command into `log`. With `killWhen`, the process is killed outright once that file appears, and that is success. */
function run(log: string, command: string, args: string[], { env, killWhen }: Step = {}): Promise<void> {
  const out = openSync(log, 'a')
  const child = spawn(command, args, { stdio: ['ignore', out, out], env: { ...process.env, ...env }, detached: true })
  closeSync(out)
  return new Promise((resolve, reject) => {
    let killed = false
    const stop = () => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* already gone */ } }
    const limit = setTimeout(stop, 20 * 60_000)
    const watch = killWhen ? setInterval(() => { if (existsSync(killWhen)) { killed = true; stop() } }, 100) : undefined
    const done = (error?: Error) => { clearTimeout(limit); clearInterval(watch); if (error) reject(error); else resolve() }
    child.on('error', done)
    child.on('exit', (code, signal) => {
      if (killWhen ? killed : code === 0) done()
      else done(new Error(`${command} ended with ${signal ?? `code ${code}`}`))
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

async function build(log: string, output: string, sources: string[]): Promise<string> {
  const binary = path.join(work, `${output}.bin`)
  const library = sources.some(file => /^@main\b/m.test(readFileSync(file, 'utf8'))) ? ['-parse-as-library'] : []
  await run(log, 'xcrun', ['swiftc', ...library, ...hostSources, ...sources, '-o', binary])
  return binary
}

/** Programs that come with their own build script, which names the folders it covers. */
const scripts = readdirSync('scripts/test').filter(file => /^ios-.+\.sh$/.test(file)).map(file => `scripts/test/${file}`)
const scripted = new Set(scripts.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/apps\/mobile\/ios\/(\w+Tests)\//g)].map(match => match[1])))

const programs: Test[] = readdirSync(ios)
  .filter(name => name.endsWith('Tests') && !scripted.has(name) && existsSync(`${ios}/${name}/main.swift`))
  .flatMap(name => {
    const own = swiftFiles(`${ios}/${name}`), extra = extraSources[name] ?? []
    // Two programs live here, each with its own entry point.
    if (name === 'HostTests') return [
      { name, body: async (log: string) => run(log, await build(log, name, [`${ios}/${name}/main.swift`]), [asset]) },
      { name: 'PackagedRuntimeChecks', body: async (log: string, root: string) => run(log, await build(log, 'PackagedRuntimeChecks', [`${ios}/${name}/PackagedRuntimeChecks.swift`]), [root]) },
    ]
    // The first process is killed between the write and its receipt; a fresh one then reopens the same folder.
    if (name === 'HostRecoveryProcessTests') return [{ name, body: async (log: string, root: string) => {
      const binary = await build(log, name, own)
      await run(log, binary, ['prepare', root, asset], { killWhen: path.join(root, 'ready.json') })
      await run(log, binary, ['recover', root, asset])
    } }]
    return [{ name, body: async (log: string, root: string) => {
      const binary = await build(log, name, [...own, ...extra])
      await run(log, binary, programArguments[name]?.(root) ?? [root], { env: { GUGU_OWNER_TEST_ROOT: root } })
    } }]
  })

const packages: Test[] = readdirSync(ios)
  .filter(name => existsSync(`${ios}/${name}/Package.swift`) && existsSync(`${ios}/${name}/Tests`))
  .map(name => ({ name: `${name} package`, body: (log, root) => run(log, 'xcrun', ['swift', 'test', '--package-path', `${ios}/${name}`, '--scratch-path', root]) }))

const tests: Test[] = [
  ...scripts.map(file => ({ name: path.basename(file, '.sh'), body: (log: string) => run(log, 'sh', [file]) })),
  ...programs,
  ...packages,
]

/** The XCTest suites run inside the built App. One the CI manifest exempts needs a host this script does not prepare. */
async function simulatorSuites(log: string): Promise<void> {
  const { exemptions } = JSON.parse(readFileSync('.github/ci-spec-coverage.json', 'utf8')) as { exemptions: Record<string, string> }
  const suites = readdirSync(`${ios}/HostValidation`)
    .filter(file => file.endsWith('Tests.swift') && !exemptions[`${ios}/HostValidation/${file}`]).map(file => file.slice(0, -'.swift'.length))
  // A tier in the environment changes the App's bundle id, which the suites check.
  const env = { GUGU_TIER: undefined }
  await run(log, 'pnpm', ['cap:sync:ios'], { env })
  const created = path.join(work, 'simulator.udid')
  await run(created, 'xcrun', ['simctl', 'create', `gugu-ios-tests-${process.pid}`, 'iPhone 17'])
  const udid = readFileSync(created, 'utf8').trim().split('\n').at(-1)!
  try {
    await run(log, 'xcrun', ['simctl', 'bootstatus', udid, '-b'])
    await run(log, 'xcodebuild', ['-project', `${ios}/App/App.xcodeproj`, '-scheme', 'IOSHostValidation', '-destination', `id=${udid}`,
      '-derivedDataPath', path.join(work, 'derived-data'), ...suites.map(suite => `-only-testing:HostValidation/${suite}`), 'CODE_SIGN_IDENTITY=-', 'test'],
    // The suites refuse to run on a simulator other than the one named here.
    { env: { ...env, TEST_RUNNER_GUGU_D_EXPECTED_SIMULATOR_UDID: udid } })
    // A suite whose class is not named after its file would be skipped in silence.
    const output = readFileSync(log, 'utf8')
    const silent = suites.filter(suite => !output.includes(`Test Suite '${suite}' passed`))
    if (silent.length) throw new Error(`did not run: ${silent.join(', ')}`)
  } finally {
    await run(log, 'xcrun', ['simctl', 'delete', udid])
  }
}

try {
  await run(path.join(work, 'agent.log'), process.execPath, ['scripts/build/build-ios-agent.mjs'])
  console.log(`${tests.length} Swift tests, ${jobs} at a time`)
  const queue = [...tests]
  await Promise.all(Array.from({ length: jobs }, async () => { for (let test = queue.shift(); test; test = queue.shift()) await runTest(test) }))
  if (process.argv.includes('--simulator')) await runTest({ name: 'HostValidation', body: simulatorSuites })
} finally {
  rmSync(work, { recursive: true, force: true })
}
if (failed.length) {
  console.log(`${failed.length} failed: ${failed.join(', ')}`)
  process.exitCode = 1
}
