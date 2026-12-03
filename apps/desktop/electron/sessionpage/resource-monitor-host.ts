import type { DeviceActionsRuntime } from '../device-actions/runtime'
import { createLogger } from '../lib/logger'
import { startResourceMonitor } from './host-api/resources'
import { appSettingsService } from './host-api/session-state'

// The resource monitor reads macOS phys_footprint through the same native helper (System.swift `process.footprint`);
// without the helper (an uncompiled dev checkout) it keeps RSS and says so.
export function installResourceMonitorHost(readRuntime: () => DeviceActionsRuntime | null): void {
  void startResourceMonitor(() => {
    const helper = readRuntime()?.macHelper()
    if (!helper) return null
    return async (pids) => {
      const { footprints } = await helper.call<{ footprints: Record<string, number> }>('process.footprint', { pids }, { timeoutMs: 5_000 })
      return new Map(Object.entries(footprints).map(([pid, bytes]) => [Number(pid), bytes]))
    }
  }).catch((error: unknown) => createLogger('resource-monitor').warn({ error }, 'could not clear trace leftovers'))
}

// The resource monitor switch is also the agents' grant to read it (ResourceMonitorSettingsPage): a monitor that was
// already on, from before that or from another start, gets the perf group connected here.
export function syncResourceMonitorPermission(emdashBoot: Promise<void>, deviceActionsRuntime: () => DeviceActionsRuntime): void {
  void emdashBoot.then(async () => {
    if (!(await appSettingsService.get('resourceMonitor')).enabled || !deviceActionsRuntime().ungrantedGroup('perf.snapshot')) return
    const result = await deviceActionsRuntime().connect('perf')
    if (!result.ok) createLogger('device-actions').warn({ code: result.code, message: result.message }, 'could not connect perf for the running resource monitor')
  }).catch((error: unknown) => createLogger('device-actions').warn({ error: String(error) }, 'could not connect perf for the running resource monitor'))
}
