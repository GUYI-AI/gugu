import { ownSettings, updateOwnSettingsKey, useOwnUserSetting } from './ownSettings'
import type { Reading } from './replica'
import { GROUP_BUILD_STEPS, GROUP_INSIDE_STEPS } from './groupTour'
import type { TourLaunch } from './productTourTask'

/** Recognize old saved positions without reconnecting the retired sidebar tour. */
export const SIDEBAR_TOUR_STEPS = ['chats', 'resizeSidebar', 'contacts', 'apps', 'assistant', 'settings'] as const
type SidebarTourStep = (typeof SIDEBAR_TOUR_STEPS)[number]
export const FIRST_AGENT_STEPS = [...GROUP_BUILD_STEPS, 'task', 'working', 'result'] as const
export const INTERFACE_TOUR_STEPS = ['interfaceChats', 'interfaceResize', 'interfaceSplit', 'interfaceAvatar'] as const
export type InterfaceTourStep = (typeof INTERFACE_TOUR_STEPS)[number]
export const TOUR_STEPS = [...FIRST_AGENT_STEPS, ...INTERFACE_TOUR_STEPS] as const

export function interfaceTourStep(step: TourStepId): step is InterfaceTourStep {
  return INTERFACE_TOUR_STEPS.some(at => at === step)
}
export type TourStepId = (typeof TOUR_STEPS)[number] | (typeof GROUP_INSIDE_STEPS)[number] | SidebarTourStep
const V1_STEPS = ['assistant', 'tasks', 'chats', 'contacts', 'apps', 'apps', 'settings'] as const

export const TOUR_FILMS = ['split', 'contacts', 'report'] as const

/** A saved active/ended guide never auto-starts. Help can resume it, including its real group. */
export type ProductTourState = { step: TourStepId; status: 'active' | 'skipped' | 'done'; chatId?: string; launch?: TourLaunch }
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
    const step = record.step === 'mention' || record.step === 'topic' ? 'details' : record.step
    if (![...TOUR_STEPS, ...GROUP_INSIDE_STEPS, ...SIDEBAR_TOUR_STEPS].includes(step as TourStepId) || (record.chatId !== undefined && (typeof record.chatId !== 'string' || !record.chatId))) throw new Error('Invalid product tour progress')
    return { step: step as TourStepId, status, ...readLaunch(record.launch), ...(record.chatId ? { chatId: record.chatId as string } : {}) }
  }
  if (record.version === 1) return numericProgress(record)
  throw new Error('Invalid product tour progress')
}

function readLaunch(value: unknown): { launch?: TourLaunch } {
  const launch = value as Partial<TourLaunch> | undefined
  return launch && typeof launch.cardId === 'string' && typeof launch.sessionId === 'string' ? { launch: launch as TourLaunch } : {}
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

export type ProductTourRequest = { mode: 'restart' } | ({ mode: 'resume' } & Pick<ProductTourState, 'step' | 'chatId' | 'launch'>) | { mode: 'films' } | { mode: 'group' }

export function useProductTourState(userId: string | null): Reading<ProductTourState | null> {
  return useOwnUserSetting(userId, parseProductTourState)
}

export function rememberProductTourState(state: ProductTourState): void {
  if (!ownSettings.key('user')) return
  ownSettings.set(['user'], (config) => (config ? { ...config, [KEY]: { version: 3, ...state } } : config))
}

export function resumableStep(state: ProductTourState | null | undefined): TourStepId | null {
  if (!state || state.status === 'done') return null
  if (state.step === 'agent') return 'task'
  return TOUR_STEPS.some((step) => step === state.step) ? state.step : null
}
