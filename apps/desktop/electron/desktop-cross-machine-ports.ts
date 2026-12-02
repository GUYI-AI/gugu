import {
  linkReachesDevice,
  sharedCrossMachineSessions,
  sharedDeviceActionCaller,
  type CrossMachineDeps,
  type DeviceActionCallerDeps,
} from './cross-machine-host'
import { buildDeviceActionsRuntime, type DeviceActionsRuntimeHostDeps } from './device-actions-runtime-host'
import type { DeviceActionsRuntime } from './device-actions/runtime'

interface DesktopCrossMachinePortsDeps {
  runtime: Omit<DeviceActionsRuntimeHostDeps, 'setDeviceActionsRuntimeInstance'>
  readReachability: () => Parameters<typeof linkReachesDevice>[1]
  readSessions: () => Omit<CrossMachineDeps, 'linkReaches'>
  readCaller: () => Omit<DeviceActionCallerDeps, 'crossMachine' | 'deviceActionsRuntime'>
}

export function createDesktopCrossMachinePorts(deps: DesktopCrossMachinePortsDeps) {
  let deviceActionsRuntimeInstance: DeviceActionsRuntime | null = null

  function deviceActionsRuntime(): DeviceActionsRuntime {
    if (deviceActionsRuntimeInstance) return deviceActionsRuntimeInstance
    return buildDeviceActionsRuntime({
      ...deps.runtime,
      setDeviceActionsRuntimeInstance: (runtime) => { deviceActionsRuntimeInstance = runtime },
    })
  }

  function linkReaches(deviceId: string): Promise<boolean> {
    return linkReachesDevice(deviceId, deps.readReachability())
  }

  function crossMachine() {
    return sharedCrossMachineSessions({ ...deps.readSessions(), linkReaches })
  }

  function deviceActionCaller() {
    return sharedDeviceActionCaller({ ...deps.readCaller(), crossMachine, deviceActionsRuntime })
  }

  return {
    deviceActionsRuntime,
    peekDeviceActionsRuntime: () => deviceActionsRuntimeInstance,
    linkReaches,
    crossMachine,
    deviceActionCaller,
  }
}
