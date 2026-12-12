/** Temporary projection for watchdogs shipped with the older two-process server. */
import path from 'node:path'
import { SUPERVISOR_HEALTH_FILE } from '@gugu/core/cloud/deviceHostInfo'
import { writeJson } from './server-startup'

export const SUPERVISOR_HEALTH_MS = 30_000
// A cold Windows account took over 90 seconds to report its first heartbeat.
// Registration and the isolated account probe must wait for the same readiness signal.
export const WINDOWS_ACCOUNT_BOOT_TIMEOUT_MS = 120_000
export function writeSupervisorHealth(home: string, input: { version: string | null; pid: number; startedAt: number }, now = Date.now()): void {
  try {
    writeJson(path.join(home, 'data', SUPERVISOR_HEALTH_FILE), {
      ...input, confirmedRestart: true, at: now,
      ...(process.platform === 'win32' ? { supervised: process.env.GUGU_SERVER_SUPERVISED === 'windows-task' } : {}),
    })
  } catch { /* This transition-only diagnostic must not stop the server. */ }
}
