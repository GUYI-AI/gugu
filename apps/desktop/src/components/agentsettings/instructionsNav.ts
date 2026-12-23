import { useSyncExternalStore } from 'react'
import type { SaveResult } from '../../lib/agentInstructions'

/** Something that can be written: the agent's own instructions, or a file in its project. */
export type Doc = {
  read: () => { text: string; rev: string }
  /** Read it again from where it lives (after a conflict, to take the newer text). */
  reload: () => Promise<void>
  save: (text: string, from: string) => Promise<SaveResult>
}

/** Text not saved yet (own instructions, or the open file): closing the settings or leaving the file asks first. */
export const dirty = { own: false, file: false }
export const instructionsDirty = { get current() { return dirty.own || dirty.file }, set current(next: boolean) { dirty.own = dirty.file = next } }
/** The open file: before leaving it, what was typed and not sent yet is saved; true once it is. */
export const settleFile: { current: (() => Promise<boolean>) | null } = { current: null }
/** With a file open, Esc / back first returns to the instructions. */
export const instructionsBack: { current: (() => boolean) | null } = { current: null }
/** Phone: an open file is the next screen, and the top bar's title is its name (as T3's phone layout). */
export const instructionsHeading = { now: null as string | null, listeners: new Set<() => void>() }
export const useInstructionsHeading = () => useSyncExternalStore((fn) => { instructionsHeading.listeners.add(fn); return () => { instructionsHeading.listeners.delete(fn) } }, () => instructionsHeading.now)
export const setHeading = (next: string | null) => { instructionsHeading.now = next; instructionsHeading.listeners.forEach((fn) => fn()) }
