// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notifyManager as readModelNotify } from '@tanstack/react-query'
import { followRendererSession, queryClient } from '../../../../apps/desktop/src/lib/replica'
import { createReactHarness } from '../../../support/testHarness'
import { DEFAULT_FILE_STORAGE, type FileStorage } from '../../../../packages/core/src/shared/fileStorage'
import { FileStorageSection } from '../../../../apps/desktop/src/components/settings/FileStorageSection'
import { devicesModel } from '../../../../apps/desktop/src/store/devicesCache'

/** This desktop as the devices replica holds it (a desktop reports no connect_via). */
const thisDevice = () => devicesModel.set([], [{ device_id: 'mac', label: 'Studio Mac', is_current_device: true, capabilities: {} } as never])

const f = vi.hoisted(() => ({ stored: {} as Record<string, unknown>, devices: {} as Record<string, boolean>, write: vi.fn(), device: vi.fn() }))
const row = () => ({ file_storage: f.stored, device_file_upload: f.devices })
// The page reads file storage from the account's own settings row (lib/ownSettings); a write puts the saved row back.
vi.mock('@gugu/core/cloud/userSettings', async (original) => ({ ...await original<object>(), readUserSettingsConfig: async () => row() }))
vi.mock('../../../../apps/desktop/src/lib/fileStorage', () => ({
  writeFileStorage: async (_user: string, change: Partial<FileStorage>) => {
    f.write(change); f.stored = { ...f.stored, ...change }
    ;(await import('../../../../apps/desktop/src/lib/ownSettings')).ownSettings.set(['user'], row())
    return f.stored
  },
  writeDeviceUpload: async (user: string, deviceId: string, upload: boolean) => {
    f.device(user, deviceId, upload); f.devices = { ...f.devices, [deviceId]: upload }
    ;(await import('../../../../apps/desktop/src/lib/ownSettings')).ownSettings.set(['user'], row())
  },
}))
// The devices here are the ones a test puts in the replica. Left real, the read loads the chat service on demand, can
// still be loading it when this file ends, and then asks the backend from inside the next file of the same worker.
vi.mock('../../../../apps/desktop/src/store/devicesRead', () => ({ readDevices: async (_owner: string, cache: { previous: () => unknown[] }) => cache.previous() }))
vi.mock('../../../../apps/desktop/src/components/settings/FileStorageDashboard', () => ({ FileStorageDashboard: () => null }))
vi.mock('../../../../apps/desktop/src/store/auth', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }))
vi.mock('react-i18next', async (importOriginal) => ({ ...await importOriginal<object>(), useTranslation: () => ({ t: (key: string) => key }) }))

describe('「文件存储与读取」: this device\'s files are one choice of its own', () => {
  let harness: ReturnType<typeof createReactHarness>
  beforeEach(() => { readModelNotify.setScheduler((callback) => { callback() }); queryClient.clear(); followRendererSession('SIGNED_IN', 'owner');
    harness = createReactHarness(); vi.clearAllMocks(); f.stored = { ...DEFAULT_FILE_STORAGE }; f.devices = {}
    thisDevice()
  })
  afterEach(() => { harness.cleanup(); vi.unstubAllGlobals() })
  const $ = (id: string) => harness.container.querySelector<HTMLSelectElement>(`#${id}`)
  async function choose(id: string, value: string) {
    await act(async () => { const el = $(id)!; el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })) })
  }

  it('a desktop uploads by default; keeping files on it is its own choice, with no cloud copy to time', async () => {
    await harness.render(createElement(FileStorageSection, { onBack: vi.fn() }))
    await vi.waitFor(() => expect($('settings-file-mode')?.value).toBe('cloud'))
    expect($('settings-kept-retention')).not.toBeNull()
    // No separate switch can leave files on a machine where nobody else can read them.
    expect(harness.container.querySelector('button[role="switch"]')).toBeNull()

    await choose('settings-file-mode', 'machine')
    expect(f.device).toHaveBeenLastCalledWith('owner', 'mac', false)
    await vi.waitFor(() => expect(harness.container.textContent).toContain('fileStorage.filesMachineHint'))
    // A kept file someone asks for is uploaded once and stays: there is no temporary copy and so no retention for it.
    expect($('settings-file-retention')).toBeNull()

    await choose('settings-file-mode', 'cloud')
    expect(f.device).toHaveBeenLastCalledWith('owner', 'mac', true)
    await vi.waitFor(() => expect(harness.container.textContent).toContain('fileStorage.filesCloudHint'))
    expect(f.write).not.toHaveBeenCalled()
  })

  it('shows the choice recorded for this device', async () => {
    f.devices = { mac: false, other: true }
    await harness.render(createElement(FileStorageSection, { onBack: vi.fn() }))
    await vi.waitFor(() => expect($('settings-file-mode')?.value).toBe('machine'))
  })

  it('one control keeps temporary files', async () => {
    f.stored = { ...DEFAULT_FILE_STORAGE, temporary_retention: '30d' }
    await harness.render(createElement(FileStorageSection, { onBack: vi.fn() }))
    await vi.waitFor(() => expect($('settings-kept-retention')?.value).toBe('30d'))
    await choose('settings-kept-retention', '1d')
    expect(f.write).toHaveBeenLastCalledWith({ temporary_retention: '1d' })
  })

  it('shows a refused retention save, then clears the error when a later save succeeds', async () => {
    f.stored = { ...DEFAULT_FILE_STORAGE, temporary_retention: '30d' }
    f.write.mockImplementationOnce(() => { throw new Error('Could not save file retention') })
    await harness.render(createElement(FileStorageSection, { onBack: vi.fn() }))
    await vi.waitFor(() => expect($('settings-kept-retention')?.value).toBe('30d'))

    await choose('settings-kept-retention', '1d')
    await vi.waitFor(() => expect(harness.container.textContent).toContain('Could not save file retention'))
    expect($('settings-kept-retention')?.value).toBe('30d')

    await choose('settings-kept-retention', '1d')
    await vi.waitFor(() => expect($('settings-kept-retention')?.value).toBe('1d'))
    expect(harness.container.textContent).not.toContain('Could not save file retention')
    expect(f.write.mock.calls).toEqual([[{ temporary_retention: '1d' }], [{ temporary_retention: '1d' }]])
  })

  it('the two phone sheets keep saved values and the same storage writes', async () => {
    vi.stubGlobal('innerWidth', 390)
    await harness.render(createElement(FileStorageSection, { onBack: vi.fn() }))
    await vi.waitFor(() => expect($('settings-file-mode')).not.toBeNull())
    const pick = async (id: string, current: string, next: string) => {
      const trigger = harness.container.querySelector<HTMLButtonElement>(`button#${id}`)!
      await act(async () => { trigger.click() })
      const sheet = document.querySelector(`[data-testid="${id}-sheet"]`)!
      expect(sheet.querySelector('.gg-phone-sheet-drag-handle')).not.toBeNull()
      expect(sheet.querySelector(`[data-option-value="${current}"]`)?.getAttribute('aria-checked')).toBe('true')
      await act(async () => { sheet.querySelector<HTMLButtonElement>(`[data-option-value="${next}"]`)!.click() })
    }
    await pick('settings-kept-retention', '7d', '30d')
    expect(f.write).toHaveBeenLastCalledWith({ temporary_retention: '30d' })
    await pick('settings-file-mode', 'cloud', 'machine')
    expect(f.device).toHaveBeenLastCalledWith('owner', 'mac', false)
  })
})
