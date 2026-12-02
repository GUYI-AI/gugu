import { adoptEmdashBridge, type EmdashBridgeLoaderDeps } from './emdash-bridge-loader'
import { fatalSessionpageBoot as showFatalSessionpageBoot, type FatalBootDeps } from './sessionpage/fatal-boot'
import type { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'

interface DesktopSessionpageBootPortsDeps {
  readBridge: () => ReturnType<typeof adoptEmdashBridge>
  readBridgeLoader: () => EmdashBridgeLoaderDeps
  readFatalBootDeps: () => FatalBootDeps
  readPlatformRecovery: () => SessionpagePlatformRecoveryCoordinator | null
}

export function createDesktopSessionpageBootPorts(deps: DesktopSessionpageBootPortsDeps) {
  function loadEmdashBridge(): ReturnType<typeof adoptEmdashBridge> {
    const bridge = deps.readBridge()
    if (bridge) return bridge
    return adoptEmdashBridge(deps.readBridgeLoader())
  }

  function fatalSessionpageBoot(err: unknown): void {
    showFatalSessionpageBoot(err, deps.readFatalBootDeps())
  }

  async function ensureSessionpageSessionReady(
    sessionId: string,
    trigger: string,
  ): Promise<{ status: 'ready' } | { status: 'failed'; error: string }> {
    return deps.readPlatformRecovery()?.ensureReady(sessionId, trigger)
      ?? { status: 'ready' }
  }

  return { loadEmdashBridge, fatalSessionpageBoot, ensureSessionpageSessionReady }
}
