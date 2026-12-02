import { app } from 'electron'
import { applyOwnerTimeZoneContext, ownerTimeZoneFromEnvironment } from './server/owner-timezone'

export function createSessionpageAgentRehydrationGate() {
  // Delivery and recovery can arrive before boot connects the real rehydration promise.
  let startSessionpageAgentRehydration!: (rehydration: Promise<void>) => void
  const sessionpageAgentRehydration = new Promise<void>((resolve, reject) => {
    startSessionpageAgentRehydration = (rehydration) => rehydration.then(resolve, reject)
  })
  void sessionpageAgentRehydration.catch(() => undefined)
  return { startSessionpageAgentRehydration, sessionpageAgentRehydration }
}

export function readDesktopGpuProcess() {
  const gpu = app.getAppMetrics().find((metric) => metric.type === 'GPU')
  return gpu ? { pid: gpu.pid, workingSetKb: gpu.memory.workingSetSize, cpuPercent: gpu.cpu.percentCPUUsage } : null
}

export function applyInheritedDesktopOwnerTimeZone(): void {
  const inheritedOwnerTimeZone = ownerTimeZoneFromEnvironment()
  if (inheritedOwnerTimeZone) applyOwnerTimeZoneContext(inheritedOwnerTimeZone)
}
