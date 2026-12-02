import { getDesktopClosureHost } from './account-closure-host'

type DesktopClosureHostDeps = Parameters<typeof getDesktopClosureHost>[0]

export function createDesktopClosureHostPort(readDeps: () => DesktopClosureHostDeps) {
  return function desktopClosureHost() {
    return getDesktopClosureHost(readDeps())
  }
}
