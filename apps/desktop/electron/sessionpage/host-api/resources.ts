// The front door through which the desktop main process (main.ts) reaches the session backend for resource monitoring and the process and data cleanup the shutdown needs.
// Re-exports only: root code imports these names from here, never from ../session directly.
export { killAllMiseProcessesSync } from '../../session/main/core/dependencies/mise-process'
export { captureReading, currentReading, historyReading } from '../../session/main/core/resource-monitor/reading'
export { startResourceMonitor } from '../../session/main/core/resource-monitor/start'
export { writeSharedUserDataPointer } from '../../session/headless/shared-user-data'
