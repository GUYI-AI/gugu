// @vitest-environment jsdom
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
const io = vi.hoisted(() => ({ config: {} as Record<string, unknown> }))
vi.mock('../../../../apps/desktop/src/lib/ownSettings', () => ({
  ownSettings: { key: () => null },
  updateOwnSettingsKey: vi.fn(),
  useOwnUserSetting: (_id: string, parse: (value: Record<string, unknown>) => unknown) => {
    try { return { state: 'value', value: parse(io.config) } } catch (error) { return { state: 'error', error } }
  },
}))
import { FIRST_AGENT_STEPS, INTERFACE_TOUR_STEPS, resumableStep, TOUR_STEPS, useProductTourState } from '../../../../apps/desktop/src/lib/productTour'
const read = (productTour: unknown) => {
  io.config = { productTour }
  let reading: ReturnType<typeof useProductTourState>
  function Progress() { reading = useProductTourState('owner'); return null }
  renderToStaticMarkup(createElement(Progress))
  return reading!
}
describe('Tour V2 shared progress', () => {
  it('uses the approved six steps in one order', () => {
    expect(FIRST_AGENT_STEPS).toEqual(['menu', 'name', 'members', 'task', 'working', 'result'])
    expect(INTERFACE_TOUR_STEPS).toEqual(['interfaceChats', 'interfaceResize', 'interfaceSplit', 'interfaceAvatar'])
    expect(TOUR_STEPS).toEqual([...FIRST_AGENT_STEPS, ...INTERFACE_TOUR_STEPS])
  })
  it('keeps old sidebar positions readable but only resumes a current interface step on request', () => {
    const old = read({ version: 3, step: 'chats', status: 'active', chatId: 'real-group' })
    expect(old).toMatchObject({ state: 'value', value: { step: 'chats', status: 'active', chatId: 'real-group' } })
    if (old.state === 'value') expect(resumableStep(old.value)).toBeNull()
    const current = read({ version: 3, step: 'interfaceResize', status: 'active', chatId: 'real-group' })
    expect(current).toMatchObject({ state: 'value', value: { step: 'interfaceResize', status: 'active', chatId: 'real-group' } })
    if (current.state === 'value') expect(resumableStep(current.value)).toBe('interfaceResize')
  })
  it.each(['tasks', 'group'])('restarts removed %s steps without auto-playing old accounts', (step) => {
    expect(read({ version: 2, step, status: 'active' })).toMatchObject({ state: 'value', value: { step: 'menu', status: 'skipped' } })
  })
  it.each(['tasks', 'group', 'settings'])('preserves completion even when the old last step was %s', (step) => {
    expect(read({ version: 2, step, status: 'done' })).toMatchObject({ state: 'value', value: { status: 'done' } })
  })
  it('migrates numeric legacy progress and keeps the unified interrupted group', () => {
    expect(read({ version: 1, phase: 'modules', index: 1 })).toMatchObject({ state: 'value', value: { step: 'menu', status: 'skipped' } })
    expect(read({ version: 1, phase: 'features', index: 3 })).toMatchObject({ state: 'value', value: { step: 'settings', status: 'done' } })
    expect(read({ version: 2, step: 'library', status: 'skipped' })).toMatchObject({ state: 'value', value: { step: 'apps', status: 'skipped' } })
    expect(read({ version: 3, step: 'task', status: 'skipped', chatId: 'real-group' })).toMatchObject({ state: 'value', value: { step: 'task', status: 'skipped', chatId: 'real-group' } })
  })
  it.each(['mention', 'topic'])('reads a saved retired %s step without reopening it', (step) => {
    expect(read({ version: 3, step, status: 'active', chatId: 'real-group' })).toMatchObject({
      state: 'value', value: { step: 'details', status: 'active', chatId: 'real-group' },
    })
  })
  it('keeps readable positions and rejects unknown progress rather than starting over', () => {
    expect(read({ version: 2, step: 'chats', status: 'skipped' })).toMatchObject({ state: 'value', value: { step: 'chats', status: 'skipped' } })
    expect(read({ version: 91, step: 'nonsense', status: 'active' }).state).toBe('error')
  })
})
