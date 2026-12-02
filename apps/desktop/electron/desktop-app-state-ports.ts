import { join } from 'node:path'
import { readStateFile, writeStateFile } from './app-state'

export function createDesktopAppStatePorts(readUserData: () => string) {
  // The close-to-tray hint is shown once per profile, using this same state file.
  function appStatePath(): string {
    return join(readUserData(), 'app-state.json')
  }

  const readAppState = (): Record<string, unknown> => readStateFile(appStatePath())
  const writeAppState = (state: Record<string, unknown>): void => writeStateFile(appStatePath(), state)

  return { readAppState, writeAppState }
}
