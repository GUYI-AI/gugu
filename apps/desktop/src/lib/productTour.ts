import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from './ownSettings'
import type { Reading } from './replica'
import { GROUP_BUILD_STEPS, GROUP_INSIDE_STEPS } from './groupTour'

/** One route, from creating a real group and agent to the existing sidebar entries. */
export const SIDEBAR_TOUR_STEPS = ['chats', 'resizeSidebar', 'contacts', 'apps', 'assistant', 'settings'] as const
export type SidebarTourStep = (typeof SIDEBAR_TOUR_STEPS)[number]
export const TOUR_STEPS = [...GROUP_BUILD_STEPS, ...GROUP_INSIDE_STEPS, ...SIDEBAR_TOUR_STEPS] as const
export type TourStepId = (typeof TOUR_STEPS)[number]
const V1_STEPS = ['assistant', 'tasks', 'chats', 'contacts', 'apps', 'apps', 'settings'] as const

/** Both the launcher and Help count the same sidebar targets. */
export function fullProductTourSteps(sidebar: readonly SidebarTourStep[]): TourStepId[] {
  return [...GROUP_BUILD_STEPS, ...GROUP_INSIDE_STEPS, ...sidebar]
}

export const TOUR_FILMS = ['split', 'contacts', 'report'] as const

/** A saved active/ended guide never auto-starts. Help can resume it, including its real group. */
export type ProductTourState = { step: TourStepId; status: 'active' | 'skipped' | 'done'; chatId?: string; topicAvailable?: boolean }
const KEY = 'productTour'

function oldStep(step: unknown, status: ProductTourState['status']): ProductTourState {
  if (step === 'tasks' || step === 'group') return { step: status === 'done' ? 'settings' : 'menu', status: status === 'done' ? 'done' : 'skipped' }
  const current = step === 'library' ? 'apps' : step
  if (!SIDEBAR_TOUR_STEPS.includes(current as SidebarTourStep)) throw new Error('Invalid product tour progress')
  return { step: current as SidebarTourStep, status }
}

/** An unknown record is an error, never mistaken for a new account. */
function parseProductTourState(config: Record<string, unknown>): ProductTourState | null {
  const value = config[KEY]
  if (value === undefined) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid product tour progress')
  const record = value as Record<string, unknown>
  if (record.version === 2 || record.version === 3) {
    const status = record.status
    if (status !== 'active' && status !== 'skipped' && status !== 'done') throw new Error('Invalid product tour progress')
    if (record.version === 2) return oldStep(record.step, status)
    if (!TOUR_STEPS.includes(record.step as TourStepId) || (record.chatId !== undefined && (typeof record.chatId !== 'string' || !record.chatId))) throw new Error('Invalid product tour progress')
    return { step: record.step as TourStepId, status, ...(record.chatId ? { chatId: record.chatId as string } : {}),
      ...(typeof record.topicAvailable === 'boolean' ? { topicAvailable: record.topicAvailable } : {}) }
  }
  if (record.version === 1) return numericProgress(record)
  throw new Error('Invalid product tour progress')
}

function numericProgress({ phase, index }: Record<string, unknown>): ProductTourState {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) throw new Error('Invalid product tour progress')
  if (phase === 'modules' && index < V1_STEPS.length) return oldStep(V1_STEPS[index], 'skipped')
  if (phase === 'features' && index < 4) return { step: 'settings', status: 'done' }
  throw new Error('Invalid product tour progress')
}

export async function saveProductTourState(userId: string, state: ProductTourState): Promise<void> {
  await updateOwnSettingsKey(userId, 'user', KEY, () => ({ version: 3, ...state }))
}

export type ProductTourRequest = { mode: 'restart' } | ({ mode: 'resume' } & Pick<ProductTourState, 'step' | 'chatId' | 'topicAvailable'>) | { mode: 'films' } | { mode: 'group' }

export function useProductTourState(userId: string | null): Reading<ProductTourState | null> {
  return useOwnUserSetting(userId, parseProductTourState)
}

export function rememberProductTourState(state: ProductTourState): void {
  if (!ownSettings.key('user')) return
  ownSettings.set(['user'], (config) => (config ? { ...config, [KEY]: { version: 3, ...state } } : config))
}

export function resumableStep(state: ProductTourState | null | undefined): TourStepId | null {
  return state && state.status !== 'done' ? state.step : null
}
