/** Installation package staging, reclamation and verified current-pointer activation. */
import { checkAccountBoot } from './server-selftest'
import fs from 'node:fs'
import path from 'node:path'
import { pruneVersions, readVersionPin, versionBinary } from './server-account-versions'
import { activityProof, readServerAccount } from './server-layout'
import { assertPackageEnvironment } from './server-package-environment.mts'
import { currentDirectory, pointCurrent as pointCurrentFile } from './server-boot.cjs'
import { legacyGuardActive, readBadVersions, readPendingVerify, writePendingVerify } from './server-startup'
import { createServerUpdateStateWriter, readUpdateRecord } from './server-update-state'

/** The staged package installed but did not boot an account: a boot failure, not an install failure. */
export class AccountBootRejectedError extends Error {}
export class ServerPackageDeferredError extends Error {}

export const isServerPackageBad = (home: string, version: string): boolean => version in readBadVersions(home)

type VersionLayout = { home: string; versions: string; version: string }
type VersionFlight = { promise: Promise<void>; ready: boolean }

type ServerTransition = { from: string; to: string; fromDir: string; toDir: string; switchedAt: number; request?: number }
const ROLLED_BACK_MESSAGE = 'Server package previously failed and was rolled back; waiting for another release'

export function pointCurrent(home: string, versionDir: string): void {
  assertPackageEnvironment(home, versionDir)
  pointCurrentFile(home, versionDir)
}

export type ServerVersionLifecycle = ReturnType<typeof createServerVersionLifecycle>
export function createServerVersionLifecycle(options: {
  layout: VersionLayout
  running?: () => Iterable<string>
  /** 试跑一个账号(缺省:真的起一个,见 server-selftest.ts checkAccountBoot)。 */
  verifyBoot?: (binary: string) => Promise<void>
}) {
  const { layout } = options
  const flights = new Map<string, VersionFlight>()
  const held = new Map<string, string>()
  const binaryFor = (version: string) => versionBinary(layout.versions, version)
  const ready = (version: string): boolean => flights.get(version)?.ready === true && fs.existsSync(binaryFor(version))
  return {
    ready,
    hold(owner: string, version: string | null): void { if (version) held.set(owner, version); else held.delete(owner) },
    async stage(version: string, work: () => Promise<unknown>): Promise<void> {
      const existing = flights.get(version)
      if (existing && (!existing.ready || ready(version))) return existing.promise
      // The lease is installed before any await. Both consumers share this exact in-flight operation.
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      const stage = { promise, ready: false }
      flights.set(version, stage)
      try {
        Promise.resolve(work())
          .then(() => assertPackageEnvironment(layout.home, path.join(layout.versions, version)))
          .then(() => Promise.resolve((options.verifyBoot ?? checkAccountBoot)(binaryFor(version)))
            .catch((error: unknown) => { throw new AccountBootRejectedError(error instanceof Error ? error.message : String(error)) }))
          .then(() => { stage.ready = true; resolve() }, reject)
      } catch (error) { reject(error) }
      try { await promise } catch (error) {
        if (flights.get(version) === stage) flights.delete(version)
        throw error
      }
    },
    switchSupervisor({ from, to, toDir, request }: ServerTransition, beforeSwitch: () => void): void {
      const { home } = layout
      if (isServerPackageBad(home, to)) throw new ServerPackageDeferredError(ROLLED_BACK_MESSAGE)
      if (!ready(to)) throw new Error('Target version has not passed account boot verification')
      assertPackageEnvironment(home, toDir)
      writePendingVerify(home, { from, to, attempts: 0, ...(request !== undefined ? { request } : {}) })
      try {
        createServerUpdateStateWriter(home).set('switching', to)
        beforeSwitch()
        pointCurrent(home, toDir)
      } catch (error) {
        fs.rmSync(path.join(home, 'data/pending-verify.json'), { force: true })
        throw error
      }
      // The new run releases its own publication lease after taking the home lock.
    },
    reclaim(): string[] {
      const { home, versions, version } = layout
      const previous = readUpdateRecord(home)?.previous
      // Legacy pins are used only during the transition.
      const legacy = previous ? null : readVersionPin(path.join(home, 'data'))
      if (!previous && !legacy) return []
      const keep = new Set([version,
        ...[...flights].filter(([, stage]) => !stage.ready).map(([stagedVersion]) => stagedVersion),
        ...held.values(), ...(options.running?.() ?? [])])
      if (previous) keep.add(previous)
      if (legacy) { keep.add(legacy.version); if (legacy.previous) keep.add(legacy.previous) }
      try { keep.add(path.basename(currentDirectory(home))) } catch { return [] }
      const pending = readPendingVerify(home)
      if (pending) { keep.add(pending.from); keep.add(pending.to) }
      // install.sh publishes its lease before the target appears. Recheck at deletion.
      const removed = pruneVersions(versions, keep, candidate => fs.existsSync(path.join(versions, '.prepared', candidate)))
      for (const candidate of removed) flights.delete(candidate)
      return removed
    },
  }
}

/** Controller handoff shares verification, pending attempts and the installation update record. */
export async function activateServerPackage(home: string, directory: string, options: {
  migrateFrom?: string
  verifyBoot?: (binary: string) => Promise<void>
  beforeSwitch?: () => void
  isBusy?: () => boolean
}): Promise<void> {
  const versions = fs.realpathSync(path.join(home, 'versions'))
  const target = fs.realpathSync(directory)
  if (path.dirname(target) !== versions) throw new Error('Candidate is outside the installation')
  const to = path.basename(target)
  if (isServerPackageBad(home, to)) throw new ServerPackageDeferredError(ROLLED_BACK_MESSAGE)
  const current = path.join(home, 'current')
  const previous = fs.existsSync(current) ? currentDirectory(home) : target
  if (options.migrateFrom && !/^[0-9][A-Za-z0-9.-]*$/.test(options.migrateFrom)) throw new Error('Invalid legacy migration version')
  const from = options.migrateFrom ? fs.realpathSync(path.join(versions, options.migrateFrom)) : previous
  if (path.dirname(from) !== versions) throw new Error('Rollback version is outside the installation')
  assertPackageEnvironment(home, from)
  const layout = { home, versions, version: path.basename(from) }
  const lifecycle = createServerVersionLifecycle({ layout, verifyBoot: options.verifyBoot })
  await lifecycle.stage(to, async () => {})
  if (!fs.existsSync(current)) { pointCurrent(home, target); return }
  if (target === previous) return
  createServerUpdateStateWriter(home).set('ready', to)
  const busy = options.isBusy ?? (() => { const account = readServerAccount(); return Boolean(account?.signedIn && activityProof(account.dataDir) !== 'idle') })
  if (legacyGuardActive(home)) throw new ServerPackageDeferredError('The legacy upgrade guard still owns the current transition')
  if (busy()) throw new ServerPackageDeferredError('Accounts are no longer idle; package activation was deferred')
  lifecycle.switchSupervisor({ from: layout.version, to, fromDir: from,
    toDir: target, switchedAt: Date.now() }, options.beforeSwitch ?? (() => {}))
}
