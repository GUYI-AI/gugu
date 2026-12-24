import type { FileProgress } from '@gugu/core/shared/fileResolver'
import { i18n } from '@/i18n'
import { platform } from '@/platform'
import type { SaveResult, SaveStream } from '@/platform/types'
import { dismissNotice, notify } from '../notices'
import { downloadBlob } from './download'
import { transferPercent } from './transferPercent'

export interface SaveTask {
  /** Aborted when the person closes the notice. */
  signal: AbortSignal
  /** How far the read has come. */
  progress: FileProgress
  /** Save one file's bytes (`platform.saveFile`; a stream is written as it arrives where the platform can). */
  save: (content: Blob | SaveStream, name: string) => Promise<SaveResult>
}

const running = new Set<string>()

async function write(content: Blob | SaveStream, name: string, signal: AbortSignal): Promise<SaveResult> {
  if (content instanceof Blob) return downloadBlob(content, name, signal)
  if (platform.saveStream) return platform.saveStream(content, name, signal)
  const parts: Uint8Array<ArrayBuffer>[] = []
  for await (const bytes of content.stream()) parts.push(bytes.slice())
  return downloadBlob(new Blob(parts, { type: content.contentType }), name)
}

/**
 * @@@save-feedback - On a phone a 「保存」 first reads the file (often a download) and only then does anything appear, so a
 * person taps again and again. It is said at once, with how far the read has come; the same `key` asked again while it runs
 * starts nothing; the end is said. Closing the notice abandons the save. The desktop's save window says all this itself.
 *
 * A failure is thrown: the caller says it in its own words. Not saved (abandoned, cancelled, already running) is
 * `saved: false`.
 */
export async function saveWithFeedback(key: string, name: string, run: (task: SaveTask) => Promise<SaveResult>): Promise<SaveResult> {
  const controller = new AbortController()
  if (platform.kind === 'electron') return run({ signal: controller.signal, progress: () => {}, save: (content, fileName) => write(content, fileName, controller.signal) })
  if (running.has(key)) return { saved: false }
  running.add(key)
  const notice = `save:${key}`
  let percent: number | null = null
  let large = false
  const say = () => notify({
    key: notice,
    title: percent === null ? i18n.t('save.running', { ns: 'messaging' }) : `${i18n.t('save.running', { ns: 'messaging' })} ${percent}%`,
    description: large ? `${name} · ${i18n.t('save.keepOpen', { ns: 'messaging' })}` : name,
    waiting: true,
    duration: Infinity,
    onDismiss: () => { running.delete(key); controller.abort() },
  })
  const progress: FileProgress = (done, total) => {
    // A stalled line says (0, 0): the figure it had stands.
    if (!total || controller.signal.aborted) return
    const next = transferPercent(done, total)
    if (next === percent) return
    percent = next
    say()
  }
  const save = (content: Blob | SaveStream, fileName: string) => {
    controller.signal.throwIfAborted()
    // Read from the other machine as it is written: the app has to stay up for all of it.
    if (!(content instanceof Blob)) { large = content.size > LARGE_BYTES; say() }
    return write(content, fileName, controller.signal)
  }
  say()
  try {
    const result = await run({ signal: controller.signal, progress, save })
    if (controller.signal.aborted) return { saved: false }
    if (result.saved && !result.announced) notify({ key: notice, title: i18n.t('save.done', { ns: 'messaging' }), description: name, tier: 'success' })
    else dismissNotice(notice)
    return result
  } catch (error) {
    if (controller.signal.aborted) return { saved: false }
    dismissNotice(notice)
    throw error
  } finally {
    // An abandoned save left the set as it was closed; a later one of the same key may be running by now.
    if (!controller.signal.aborted) running.delete(key)
  }
}

/** Above this a save read from another machine takes long enough to say what it needs. */
const LARGE_BYTES = 20 * 1024 * 1024
