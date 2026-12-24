import type { FileProgress } from '@gugu/core/shared/fileResolver'
import { transferPercent } from './files/transferPercent'
import { dismissNotice, notify } from './notices'

const KEY = 'handover'
let current: AbortController | null = null

/**
 * @@@handover-feedback - Handing files to another app reads them first (a download when this phone does not hold them), and
 * the system's sheet only comes after. So it is said at once, with how far the download has come: a tap with nothing on
 * screen reads as a freeze. Closing the notice abandons the handover (`signal`): a sheet popping up after that would be a
 * surprise, and so would one from an earlier tap, so a new handover abandons the one before it.
 *
 * `track` gives one file's read a line to report on. False: abandoned.
 */
export async function withHandoverNotice(
  label: string,
  run: (signal: AbortSignal, track: () => FileProgress) => Promise<void>,
): Promise<boolean> {
  current?.abort()
  const controller = current = new AbortController()
  const reads: Array<{ done: number; total: number }> = []
  const say = () => {
    // A file already on this phone reports nothing, so it is not in the figure.
    const done = reads.reduce((sum, read) => sum + read.done, 0), total = reads.reduce((sum, read) => sum + read.total, 0)
    const percent = done > 0 ? transferPercent(done, total) : null
    notify({ key: KEY, title: percent === null ? label : `${label} ${percent}%`, waiting: true, duration: Infinity, onDismiss: () => controller.abort() })
  }
  const track = (): FileProgress => {
    const read = { done: 0, total: 0 }
    reads.push(read)
    return (done, total) => {
      // A stalled line says (0, 0): the figure it had stands.
      if (!total || controller.signal.aborted) return
      Object.assign(read, { done, total })
      say()
    }
  }
  say()
  try {
    await run(controller.signal, track)
    return !controller.signal.aborted
  } catch (error) {
    if (controller.signal.aborted) return false
    throw error
  } finally {
    if (current === controller) {
      current = null
      dismissNotice(KEY)
    }
  }
}
