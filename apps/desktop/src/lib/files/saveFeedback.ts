import type { FileProgress } from '@gugu/core/shared/fileResolver'
import type { Keeping } from '../../../shared/keeping'
import { i18n } from '@/i18n'
import { platform } from '@/platform'
import type { SaveResult, SaveStream } from '@/platform/types'
import { dismissNotice, notify } from '../notices'
import { downloadBlob } from './download'
import { transferPercent } from './transferPercent'

export interface SaveTask {
  /** Aborted when the person taps the notice's 「取消」. */
  signal: AbortSignal
  /** How far the read has come. */
  progress: FileProgress
  /** Save one file's bytes (`platform.saveFile`; a stream is written as it arrives where the platform can). */
  save: (content: Blob | SaveStream, name: string) => Promise<SaveResult>
}

/** The saves under way, by key: each brings its notice back. */
const running = new Map<string, () => void>()

async function write(content: Blob | SaveStream, name: string, leave: Keeping, signal: AbortSignal, handedOver?: () => void): Promise<SaveResult> {
  if (content instanceof Blob) return downloadBlob(content, name, leave, signal, handedOver)
  if (platform.saveStream) return platform.saveStream(content, name, leave, signal, handedOver)
  const parts: Uint8Array<ArrayBuffer>[] = []
  for await (const bytes of content.stream()) parts.push(bytes.slice())
  return downloadBlob(new Blob(parts, { type: content.contentType }), name, leave, signal)
}

/**
 * @@@save-feedback - On a phone a 「保存」 first reads the file (often a download) and only then does anything appear, so a
 * person taps again and again. It is said at once, with how far the read has come; the same `key` asked again while it runs
 * starts nothing and brings the notice back; the end is said. Closing the notice only puts it away: the save goes on until
 * its 「取消」 is tapped, which is offered until the system has the bytes. The desktop's save window says all this itself.
 *
 * A failure is thrown: the caller says it in its own words. Not saved (cancelled, already running) is `saved: false`.
 */
export async function saveWithFeedback(key: string, name: string, leave: Keeping, run: (task: SaveTask) => Promise<SaveResult>): Promise<SaveResult> {
  const controller = new AbortController()
  if (platform.kind === 'electron') return run({ signal: controller.signal, progress: () => {}, save: (content, fileName) => write(content, fileName, leave, controller.signal) })
  const shown = running.get(key)
  if (shown) {
    shown()
    return { saved: false }
  }
  const notice = `save:${key}`
  let percent: number | null = null
  let large = false
  let putAway = false
  let handedOver = false
  const cancel = () => { running.delete(key); controller.abort(); dismissNotice(notice) }
  const say = () => {
    if (putAway) return
    notify({
      key: notice,
      title: percent === null ? i18n.t('save.running', { ns: 'messaging' }) : `${i18n.t('save.running', { ns: 'messaging' })} ${percent}%`,
      description: large ? `${name} · ${i18n.t('save.keepOpen', { ns: 'messaging' })}` : name,
      waiting: true,
      duration: Infinity,
      action: handedOver ? undefined : { label: i18n.t('save.cancel', { ns: 'messaging' }), onClick: cancel },
      onDismiss: () => { putAway = true },
    })
  }
  // Asked for again: in front of whatever other notices are up.
  running.set(key, () => { putAway = false; dismissNotice(notice); say() })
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
    return write(content, fileName, leave, controller.signal, () => { handedOver = true; say() })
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
    // A cancelled save left the map as it was cancelled; a later one of the same key may be running by now.
    if (!controller.signal.aborted) running.delete(key)
  }
}

/** Above this a save read from another machine takes long enough to say what it needs. */
const LARGE_BYTES = 20 * 1024 * 1024
