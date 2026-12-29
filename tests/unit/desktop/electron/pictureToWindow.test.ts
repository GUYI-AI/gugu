/**
 * Accounts in their own processes: the account's process leaves a picture in a folder of the account's own directory, and
 * the window scales it (imagePreview.ts @@@picture-to-window). Real files; the link and the renderer are stood in for.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({ userData: '', renderer: vi.fn(), window: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => f.userData } }))
vi.mock('../../../../apps/desktop/electron/ipc-bridge', () => ({ invokeRendererImages: f.renderer }))
vi.mock('../../../../apps/desktop/electron/foundation/server/window-calls', async original => ({ ...await original<object>(), callWindow: f.window }))
const { answerMarkPicture, answerScaleImage, clearPicturesToScale, rendererMarkPicture, rendererScaleImage } = await import('../../../../apps/desktop/electron/imagePreview')

const edge = { fit: 'edge', max: 256, type: 'image/webp', quality: 0.9 } as const
const small = { bytes: new Uint8Array([7, 8, 9]), type: 'image/webp', width: 256, height: 192 }
const posix = process.platform !== 'win32'
let root = '', account = '', folder = ''
beforeEach(() => {
  vi.stubEnv('GUGU_SERVER_MODE', '1')
  vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
  root = mkdtempSync(join(tmpdir(), 'picture-to-window-'))
  account = join(root, 'accounts', 'a')
  folder = join(account, 'pictures-to-scale')
  f.userData = account
  f.renderer.mockResolvedValue(small)
  // Over the link, as JSON; the window's userData is the root its accounts' directories are in.
  f.window.mockImplementation(async (_method: string, params: unknown) => {
    f.userData = root
    try { return JSON.parse(JSON.stringify(await answerScaleImage(JSON.parse(JSON.stringify(params)), 'a'))) } finally { f.userData = account }
  })
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); rmSync(root, { recursive: true, force: true }) })
const inWindow = (params: unknown, who = 'a') => { f.userData = root; return answerScaleImage(params, who) }

it('scales a picture over the size of the link, from a file only the account can read, and leaves nothing', async () => {
  const photo = new Uint8Array(12 * 1024 * 1024).fill(5)
  f.renderer.mockImplementation(async () => {
    const [file] = readdirSync(folder)
    if (posix) {
      expect(statSync(folder).mode & 0o777).toBe(0o700)
      expect(statSync(join(folder, file!)).mode & 0o777).toBe(0o600)
    }
    return small
  })
  await expect(rendererScaleImage(photo, 'image/jpeg', edge)).resolves.toEqual(small)
  const [command, sent] = f.renderer.mock.calls[0]!
  expect(command).toBe('scale')
  expect(sent).toMatchObject({ contentType: 'image/jpeg', ...edge })
  expect(Buffer.from((sent as { bytes: Uint8Array }).bytes).equals(Buffer.from(photo))).toBe(true)
  expect(JSON.stringify(f.window.mock.calls[0]).length).toBeLessThan(300)
  expect(readdirSync(folder)).toEqual([])
})

it.each([
  ['the window cannot decode it', () => f.renderer.mockRejectedValue(new Error('The source image could not be decoded')), /could not be decoded/],
  ['the account is not shown any more, or the link closed', () => f.window.mockRejectedValue(new Error('This window does not show that account now')), /does not show/],
  ['the window answers something else', () => f.window.mockResolvedValue({}), /base64/],
])('removes the file and says why when %s', async (_name, fail, why) => {
  fail()
  await expect(rendererScaleImage(new Uint8Array([1]), 'image/png', edge)).rejects.toThrow(why)
  expect(readdirSync(folder)).toEqual([])
})

it('clears what an ended process left when the next one starts, and only that folder', () => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'left'), 'x')
  writeFileSync(join(account, 'kept'), 'x')
  clearPicturesToScale()
  clearPicturesToScale()
  expect(existsSync(folder)).toBe(false)
  expect(readFileSync(join(account, 'kept'), 'utf8')).toBe('x')
})

const name = '3f0f7d0e-6f0a-4c55-9d55-0c2a1c9b7a11'
it('the window reads only a file left in the folder of the account that asks', async () => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(account, 'secret'), 'x')
  writeFileSync(join(folder, name), 'x')
  for (const file of ['../secret', `./${name}`, `/${name}`, join(folder, name), 'secret', `..\\${name}`, '']) {
    await expect(inWindow({ file, contentType: 'image/png', ...edge }), file).rejects.toThrow()
  }
  await expect(inWindow({ file: name, contentType: 'image/png', ...edge }, 'b')).rejects.toThrow(/ENOENT/)
  await expect(inWindow({ file: name, contentType: 'image/png', ...edge }, '../a')).rejects.toThrow(/not an account id/)
  expect(f.renderer).not.toHaveBeenCalled()
  await expect(inWindow({ file: name, contentType: 'image/png', ...edge })).resolves.toMatchObject({ width: 256 })
})

it.runIf(posix)('the window follows no link, neither the file nor the folder', async () => {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(account, 'secret'), 'x')
  symlinkSync(join(account, 'secret'), join(folder, name))
  await expect(inWindow({ file: name, contentType: 'image/png', ...edge })).rejects.toThrow(/Not a picture/)
  rmSync(folder, { recursive: true })
  const elsewhere = join(root, 'elsewhere')
  mkdirSync(elsewhere)
  writeFileSync(join(elsewhere, name), 'x')
  symlinkSync(elsewhere, folder)
  await expect(inWindow({ file: name, contentType: 'image/png', ...edge })).rejects.toThrow(/Not a picture/)
  expect(f.renderer).not.toHaveBeenCalled()
})

it('a window with its account in one process hands the picture to its renderer as before', async () => {
  vi.stubEnv('GUGU_SERVER_MODE', '0')
  await expect(rendererScaleImage(new Uint8Array([1, 2]), 'image/png', edge)).resolves.toEqual(small)
  expect(f.renderer).toHaveBeenCalledExactlyOnceWith('scale', { bytes: new Uint8Array([1, 2]), contentType: 'image/png', ...edge })
  expect(f.window).not.toHaveBeenCalled()
  expect(existsSync(folder)).toBe(false)
})

it('hands a picture to mark to the window the same way, and leaves nothing', async () => {
  const marked = new Uint8Array([4, 5, 6])
  f.renderer.mockResolvedValue({ bytes: marked })
  f.window.mockImplementation(async (method: string, params: unknown) => {
    expect(method).toBe('markPicture')
    f.userData = root
    try { return JSON.parse(JSON.stringify(await answerMarkPicture(JSON.parse(JSON.stringify(params)), 'a'))) } finally { f.userData = account }
  })
  await expect(rendererMarkPicture(new Uint8Array([1, 2, 3]), 'image/png')).resolves.toEqual(marked)
  expect(f.renderer).toHaveBeenCalledExactlyOnceWith('mark', { bytes: new Uint8Array([1, 2, 3]), contentType: 'image/png' })
  expect(readdirSync(folder)).toEqual([])
})
