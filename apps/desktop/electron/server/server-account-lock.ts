import { spawnSync } from '@gugu/core/local/childProcess'
import { windowsLockOwner } from './server-boot.cjs'
import fs from 'node:fs'
import { createAccountLockProbe } from './server-account-lock-probe.cjs'
export type { AccountLockDeps } from './server-account-lock-probe.cjs'

const probe = createAccountLockProbe({ fs, spawnSync, platform: process.platform, windowsLockOwner, kill: (pid, signal) => process.kill(pid, signal) })
export const accountLockHolder = probe.holder
export const accountLockDataDirs = probe.directories
export const sameAccountLockInode = probe.same
