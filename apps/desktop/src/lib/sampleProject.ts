import { readOwnSettings, updateOwnSettings, useOwnUserSetting } from './ownSettings'
import { rendererLogger } from './log'

// The sample project (#709) is bundled content: no project, folder, group, message or agent rows exist
// for it. This one account key is the only thing that decides whether it is shown. Only the new
// first-run intro writes it, so accounts that existed before never get the sample; a dismissal keeps
// the key, so the sample never comes back on any device.
// #2569 the first message sent in the sample turns it into a real group with the sample's folder mounted. Version 2
// records how far that got: `projectId` once the folder exists as this computer's engine project (a retry or another
// window continues with it, ❌ makes a second one), `chatId` once its files are written and its group exists (the sample
// gives way wherever that group is listed).
export type SampleProjectState =
  | { version: 1; dismissed: boolean }
  | { version: 2; dismissed: boolean; projectId: string; chatId?: string }
const KEY = 'sampleProject'
const log = rendererLogger('sample-project')
const listeners = new Set<(userId: string) => void>()

function parseSampleProject(config: Record<string, unknown>): SampleProjectState | null {
  const value = config[KEY]
  if (value === undefined) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid sample project state')
  const { version, dismissed, projectId, chatId } = value as Record<string, unknown>
  if (typeof dismissed !== 'boolean') throw new Error('Invalid sample project state')
  if (version === 1) return { version: 1, dismissed }
  if (version !== 2 || typeof projectId !== 'string' || !projectId || (chatId !== undefined && (typeof chatId !== 'string' || !chatId))) {
    throw new Error('Invalid sample project state')
  }
  return { version: 2, dismissed, projectId, ...(chatId ? { chatId } : {}) }
}

/** Read failures propagate: the caller shows no sample and logs, ❌ guesses either way. */
export async function readSampleProject(userId: string): Promise<SampleProjectState | null> {
  return parseSampleProject(await readOwnSettings(userId, 'user'))
}

/**
 * The sample is still in the list, waiting to be tried (the key is there and not dismissed). null = not read yet or
 * unreadable. The group guide waits for it: the sample is the person's first group (GroupTour).
 */
export function useSampleProjectWaiting(userId: string | null): boolean | null {
  const reading = useOwnUserSetting(userId, parseSampleProject)
  return reading.state === 'value' ? reading.value !== null && !reading.value.dismissed : null
}

/** The main window is already mounted under the intro, so whoever shows the sample re-reads on change. */
export function subscribeSampleProject(listener: (userId: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function notifySampleProject(userId: string): void {
  for (const listener of listeners) {
    try {
      listener(userId)
    } catch (error) {
      log.error({ error: String(error) }, 'sample project listener failed')
    }
  }
}

/** Keep the key as a tombstone. Only acknowledge removal after the account save succeeds. */
export async function dismissSampleProject(userId: string): Promise<void> {
  await updateOwnSettings(userId, 'user', (config) => {
    const state = parseSampleProject(config)
    return { ...config, [KEY]: state?.version === 2 ? { ...state, dismissed: true } : { version: 1, dismissed: true } }
  })
  notifySampleProject(userId)
}

/**
 * #2569 Record how far turning the sample into a project got, on the latest row (another window may have written since).
 * A key that is gone or malformed is not guessed over: the save fails and says so.
 */
export async function recordSampleProjectConversion(userId: string, became: { projectId: string; chatId?: string }): Promise<void> {
  await updateOwnSettings(userId, 'user', (config) => {
    const state = parseSampleProject(config)
    if (!state) throw new Error('This account has no sample project to turn into a project')
    return { ...config, [KEY]: { version: 2, dismissed: state.dismissed, projectId: became.projectId, ...(became.chatId ? { chatId: became.chatId } : {}) } }
  })
  notifySampleProject(userId)
}

/**
 * Called when the first-run intro is left, after first-run hints are enrolled. An existing key is kept, and this
 * window's readers re-read it either way (another instance may have written it first). Never throws: a failure only
 * costs this account its sample project and must not keep the person out of the app.
 */
export async function enrollSampleProject(userId: string): Promise<void> {
  try {
    // A key another window/device wrote (or dismissed) is kept; the write rechecks the latest row on every attempt.
    if (!parseSampleProject(await readOwnSettings(userId, 'user'))) {
      await updateOwnSettings(userId, 'user', (latest) => parseSampleProject(latest)
        ? latest : { ...latest, [KEY]: { version: 1, dismissed: false } })
    }
  } catch (error) {
    log.error({ error: String(error) }, 'enroll sample project failed')
    return
  }
  notifySampleProject(userId)
}
