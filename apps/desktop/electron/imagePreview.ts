import { randomUUID } from 'node:crypto'
import { constants, rmSync } from 'node:fs'
import { lstat, mkdir, open, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { z } from 'zod'
import { dataPath } from '@gugu/core/local/state/localData'
import { invokeRendererImages } from './ipc-bridge'
import { callWindow } from './foundation/server/window-calls'
import { IMAGE_PREVIEW, type ScaleImage } from '../shared/image-preview'
import { sessionDataDirFor } from '../shared/session-layout'
import { screenOf } from '../shared/device-kind'

type MainScaledImage = { bytes: Uint8Array; type: string; width: number; height: number }

/**
 * An image scaled for the desktop's main process by the window's renderer (src/lib/imagePreview.ts scaleImage), where
 * createImageBitmap decodes off every thread anyone waits on. Main never decodes a photo itself: nativeImage decodes on
 * main's own thread, and a 12 MP photo stopped it for 0.2–0.5 s. The window lives as long as the app (closing it hides it
 * to the tray), so main always has a renderer to ask; a renderer that cannot decode the format rejects. An account's
 * process has no renderer: it asks the window (@@@picture-to-window).
 */
export async function rendererScaleImage(bytes: Uint8Array, contentType: string, options: ScaleImage): Promise<MainScaledImage> {
  if (screenOf() !== 'here') return await scaledByWindow(bytes, contentType, options)
  return await invokeRendererImages('scale', { bytes, contentType, ...options }) as MainScaledImage
}

/**
 * @@@picture-to-window - A photo is large to send to the window as text over the link, so an account's process leaves it
 * in a folder of the account's own directory and names the file; only the small picture comes back over the link. The
 * process that wrote the file removes it, whatever the answer; what a process that died left goes when the next one
 * starts. The window works out the folder from the account at the other end of the link, and reads nothing but a file of
 * the name given here.
 */
const folderIn = (accountDirectory: string) => dataPath(accountDirectory, 'pictures-to-scale')
const asked = z.object({
  file: z.string().uuid(), contentType: z.string(),
  fit: z.enum(['width', 'edge']), max: z.number().int().positive(), type: z.enum(['image/webp', 'image/jpeg']), quality: z.number().min(0).max(1).optional(),
})
const answered = z.object({ base64: z.string(), type: z.string(), width: z.number(), height: z.number() })
export type ScaleRequest = z.infer<typeof asked>
export type ScaledByWindow = z.infer<typeof answered>

async function scaledByWindow(bytes: Uint8Array, contentType: string, options: ScaleImage): Promise<MainScaledImage> {
  return await leftForWindow(bytes, async file => {
    const { base64, ...picture } = answered.parse(await callWindow('scaleImage', { file, contentType, ...options }))
    return { bytes: new Uint8Array(Buffer.from(base64, 'base64')), ...picture }
  })
}

/** The picture lies in the account's folder, under a name only, while `ask` has the window work on it. */
async function leftForWindow<T>(bytes: Uint8Array, ask: (file: string) => Promise<T>): Promise<T> {
  const folder = folderIn(app.getPath('userData')), file = randomUUID(), path = join(folder, file)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  try {
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    return await ask(file)
  } finally {
    await rm(path, { force: true })
  }
}

const marking = z.object({ file: z.string().uuid(), contentType: z.string() })
const marked = z.object({ base64: z.string() })
export type MarkRequest = z.infer<typeof marking>
export type MarkedByWindow = z.infer<typeof marked>

/**
 * A generated picture with the AI mark drawn on it, by the window's canvas (src/lib/files/imagePreview.ts
 * markAiPicture): the desktop package ships no decoder of its own for main to draw with.
 */
export async function rendererMarkPicture(bytes: Uint8Array, contentType: string): Promise<Uint8Array> {
  if (screenOf() === 'here') return (await invokeRendererImages('mark', { bytes, contentType }) as { bytes: Uint8Array }).bytes
  return await leftForWindow(bytes, async file =>
    new Uint8Array(Buffer.from(marked.parse(await callWindow('markPicture', { file, contentType })).base64, 'base64')))
}

/** The window marks a picture the process of `account` left for it. */
export async function answerMarkPicture(params: unknown, account: string): Promise<MarkedByWindow> {
  const { file, contentType } = marking.parse(params)
  const folder = folderIn(sessionDataDirFor(app.getPath('userData'), account))
  const { bytes } = await invokeRendererImages('mark', { bytes: await pictureIn(folder, file), contentType }) as { bytes: Uint8Array }
  return { base64: Buffer.from(bytes).toString('base64') }
}

/** An account's process starts: what an earlier one was still having scaled when it ended. */
export function clearPicturesToScale(): void {
  rmSync(folderIn(app.getPath('userData')), { recursive: true, force: true })
}

/** The window scales a picture the process of `account` left for it. */
export async function answerScaleImage(params: unknown, account: string): Promise<ScaledByWindow> {
  const { file, contentType, ...options } = asked.parse(params)
  const folder = folderIn(sessionDataDirFor(app.getPath('userData'), account))
  const { bytes, ...picture } = await invokeRendererImages('scale', { bytes: await pictureIn(folder, file), contentType, ...options }) as MainScaledImage
  return { base64: Buffer.from(bytes).toString('base64'), ...picture }
}

async function pictureIn(folder: string, file: string): Promise<Uint8Array> {
  const path = join(folder, file)
  // Windows has no O_NOFOLLOW: there the look before opening is what refuses a link.
  if (!(await lstat(folder)).isDirectory() || !(await lstat(path)).isFile()) throw new Error('Not a picture left to be scaled')
  const handle = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW))
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Not a picture left to be scaled')
    return new Uint8Array(await handle.readFile())
  } finally {
    await handle.close()
  }
}

/** An image's preview for main's uploads: the same preview the renderer draws for its own. */
export async function rendererImagePreview(original: Blob, contentType: string): Promise<Blob> {
  const preview = await rendererScaleImage(new Uint8Array(await original.arrayBuffer()), contentType, IMAGE_PREVIEW)
  return new Blob([new Uint8Array(preview.bytes)], { type: preview.type })
}
