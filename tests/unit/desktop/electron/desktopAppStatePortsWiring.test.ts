import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readStateFile, writeStateFile } from '../../../../apps/desktop/electron/app-state'
import { createDesktopAppStatePorts } from '../../../../apps/desktop/electron/desktop-app-state-ports'

vi.mock('../../../../apps/desktop/electron/app-state', () => ({
  readStateFile: vi.fn(),
  writeStateFile: vi.fn(),
}))

it('reads and writes app-state.json through the existing helpers using the live userData path', () => {
  const state = { closeToTrayHintShown: true }
  const app = { getPath: vi.fn().mockReturnValueOnce('/before').mockReturnValueOnce('/after') }
  vi.mocked(readStateFile).mockReturnValue(state)
  const ports = createDesktopAppStatePorts(() => app.getPath('userData'))

  expect(app.getPath).not.toHaveBeenCalled()
  expect(ports.readAppState()).toBe(state)
  ports.writeAppState(state)
  expect(app.getPath.mock.calls).toEqual([['userData'], ['userData']])
  expect(readStateFile).toHaveBeenCalledExactlyOnceWith(join('/before', 'app-state.json'))
  expect(writeStateFile).toHaveBeenCalledExactlyOnceWith(join('/after', 'app-state.json'), state)
})
