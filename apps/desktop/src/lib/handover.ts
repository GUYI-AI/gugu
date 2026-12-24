import type { FileProgress, ResolvedFile } from '@gugu/core/shared/fileResolver'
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
 * `open` resolves one file with a line for its read to report on; the files are resolved together and then read in the order
 * opened, so one figure covers them all and only goes up. False: abandoned.
 */
export async function withHandoverNotice(
  label: string,
  run: (signal: AbortSignal, open: (resolve: (progress: FileProgress) => Promise<ResolvedFile>) => Promise<ResolvedFile>) => Promise<void>,
): Promise<boolean> {
  current?.abort()
  const controller = current = new AbortController()
  const files: Array<{ done: number; size: number }> = []
  const say = () => {
    const done = files.reduce((sum, file) => sum + file.done, 0)
    const percent = done > 0 ? transferPercent(done, files.reduce((sum, file) => sum + file.size, 0)) : null
    notify({ key: KEY, title: percent === null ? label : `${label} ${percent}%`, waiting: true, duration: Infinity, onDismiss: () => controller.abort() })
  }
  const open = async (resolve: (progress: FileProgress) => Promise<ResolvedFile>) => {
    const file = { done: 0, size: 0 }
    const before = files.push(file) - 1
    const resolved = await resolve((done, total) => {
      // A stalled line says (0, 0): the figure it had stands.
      if (!total || controller.signal.aborted) return
      // The files ahead of this one have been read, downloaded or not (one already on this phone reports nothing).
      for (const earlier of files.slice(0, before)) earlier.done = earlier.size
      file.done = done
      say()
    })
    if (resolved.status === 'ready') file.size = resolved.revision.size_bytes
    return resolved
  }
  say()
  try {
    await run(controller.signal, open)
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
