// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionTitleModelRow } from '@renderer/features/settings/components/SessionSettingsRows'
import { SESSION_HOST_BRIDGE_KEY } from '@renderer/lib/electron-api'
import { translateSessionMessage } from '@renderer/localization/locale-store'
import { SESSION_TITLE_MODELS_CHANNEL } from '@shared/core/sessions/session-title-namer'
import { queryClient } from '@/lib/replica'
import { clickElement, createReactHarness, renderWithAppProviders } from '../../../support/testHarness'

const { update, resetField, settings } = vi.hoisted(() => ({
  update: vi.fn(),
  resetField: vi.fn(),
  settings: { titleModel: 'model-retired' },
}))
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({
  useAppSettingsKey: () => ({
    settings: { state: 'value', value: { value: settings } },
    update, resetField, isSaving: false, isFieldOverridden: () => true,
  }),
}))

const models = [
  { id: 'locked', displayName: 'Membership model', requiresMembership: true },
  { id: 'standard', displayName: 'Standard model', requiresMembership: false },
]
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear()
  vi.clearAllMocks()
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); queryClient.clear(); vi.unstubAllGlobals() })

function stubCatalog(read: () => Promise<typeof models>) {
  vi.stubGlobal(SESSION_HOST_BRIDGE_KEY, {
    invoke: (channel: string) => {
      if (channel === SESSION_TITLE_MODELS_CHANNEL) return read()
      throw new Error(`Unexpected catalog call: ${channel}`)
    },
  })
}

const trigger = () => harness.container.querySelector<HTMLButtonElement>('[role="combobox"]')!
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
const choose = async (label: string) => clickElement(options().find(option => option.textContent === label)!)

it('hides a stored id while reading and puts available models ahead of membership options', async () => {
  const pending = Promise.withResolvers<typeof models>()
  stubCatalog(() => pending.promise)
  await renderWithAppProviders(harness, <SessionTitleModelRow />)
  expect(trigger().textContent).not.toContain('model-retired')
  await act(async () => pending.resolve(models))
  await vi.waitFor(() => expect(trigger().textContent).toContain('model-retired'))

  await clickElement(trigger())
  await vi.waitFor(() => expect(options()).toHaveLength(4))
  expect(options().slice(0, 3).map(option => option.textContent)).toEqual([
    'model-retired', 'Standard model', `Membership model${translateSessionMessage('taskDefaults.titleModelMembership')}`,
  ])
  expect(options()[2]?.getAttribute('aria-disabled')).toBe('true')
  await choose('Standard model')
  expect(update).toHaveBeenCalledExactlyOnceWith({ titleModel: 'standard' })
})

it('resets the title setting when the auxiliary row selects the recommended option', async () => {
  stubCatalog(async () => models)
  await renderWithAppProviders(harness, <SessionTitleModelRow auxiliary />)
  await clickElement(trigger())
  const recommended = translateSessionMessage('customModels.defaultRecommended')
  await vi.waitFor(() => expect(options().some(option => option.textContent === recommended)).toBe(true))
  await choose(recommended)
  expect(resetField).toHaveBeenCalledExactlyOnceWith('titleModel')
  expect(update).not.toHaveBeenCalled()
})
