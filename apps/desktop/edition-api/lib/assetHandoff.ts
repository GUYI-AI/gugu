import type { HandoffChoice, HandoffResult, HandoffSources } from '../../shared/asset-handoff'
export type { HandoffChoice, HandoffResult, HandoffSources }
export { serverCommand } from '@gugu/core/cloud/serverCommand'

export function canHandoffHere(): boolean {
  return typeof globalThis.window?.electronAPI?.invoke === 'function'
}
export async function listHandoffSources(): Promise<HandoffSources> {
  if (!canHandoffHere()) throw new Error('Local desktop required')
  return await window.electronAPI!.invoke('assets:handoff', { action: 'list' }) as HandoffSources
}
export async function submitHandoffChoices(choices: HandoffChoice[]): Promise<HandoffResult[]> {
  if (!canHandoffHere()) throw new Error('Local desktop required')
  return await window.electronAPI!.invoke('assets:handoff', { action: 'submit', choices }) as HandoffResult[]
}
