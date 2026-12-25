import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import indexDocument from '../../../../../index.html?raw'
import poster from '../../../../lib/startup-motion-poster.svg?raw'
import { LOCALE_CHANGED_EVENT } from '../../../../../shared/locale'
import { setBrand, type OrganizationBrand } from '../../../../lib/brand'
import { startStartupMotion, claimStartupBrand, commitStartupContent, discardStartupMotion, hasStartupMotion } from '../../../../lib/startup-motion'

// The edition's own picture: the personal edition has none, so one is stood in for the closed edition here.
const edition = vi.hoisted(() => ({ startupPicture: vi.fn((): { moves: boolean; read(): Promise<Blob | null> } | null => null) }))
vi.mock('@gugu/edition/boot', () => edition)

const team: OrganizationBrand = { name: '青澜工作台', slogan: '让每一件事，都有人在做。', word: '', logo: null, logoDark: null, accent: null, emptyBare: false }
const still = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#1f8a9e"/></svg>')
const firstFrameScript = [...indexDocument.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]!).find(text => text.includes('guguStartupBrand'))!
const added: Element[] = []

function mount(): HTMLElement {
  const style = document.createElement('style')
  style.textContent = indexDocument.match(/<style>([\s\S]*?)<\/style>/)![1]!
  const boot = document.createElement('div')
  boot.setAttribute('data-gugu-boot', '')
  boot.innerHTML = poster
  document.head.append(style)
  document.body.append(boot)
  added.push(style, boot)
  return boot
}
/** What the parser does right after the boot element: run the page's own script, before any module. */
function parseFirstFrameScript(): void {
  const script = document.createElement('script')
  script.textContent = firstFrameScript
  document.body.append(script)
  added.push(script)
}
type FrameTree = { frame: { id: string; name?: string }; childFrames?: FrameTree[] }
const session = () => cdp() as unknown as { send<T = unknown>(method: string, params?: object): Promise<T> }
// Reduced motion draws the settled word at once, so the pixels do not depend on when they are read.
const reducedMotion = (reduce: boolean) => session().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] })
async function lettersIn(frame: HTMLIFrameElement): Promise<{ label: string; pixels: number; clipped: number }> {
  const { frameTree } = await session().send<{ frameTree: FrameTree }>('Page.getFrameTree')
  const find = (node: FrameTree): string | null => node.frame.name === frame.name ? node.frame.id : (node.childFrames ?? []).map(find).find(Boolean) ?? null
  const { executionContextId } = await session().send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId: find(frameTree), worldName: 'startup-brand-proof' })
  const { result } = await session().send<{ result: { value: { label: string; pixels: number; clipped: number } } }>('Runtime.evaluate', { contextId: executionContextId, returnByValue: true, expression: `(() => {
    const canvas = document.querySelector('canvas'), { width, height } = canvas, data = canvas.getContext('2d').getImageData(0, 0, width, height).data
    let pixels = 0, clipped = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 40) { pixels++; if (y === 0 || y === height - 1) clipped++ }
    return { label: canvas.getAttribute('aria-label'), pixels, clipped }
  })()` })
  return result.value
}

afterEach(async () => {
  await reducedMotion(false)
  discardStartupMotion()
  for (const element of added.splice(0)) element.remove()
  setBrand(null)
  edition.startupPicture.mockReset().mockReturnValue(null)
})

it('leaves the gugu poster alone with no team look', () => {
  const boot = mount()
  parseFirstFrameScript()
  expect(boot.querySelector('svg')).not.toBeNull()
  expect(boot.querySelector('[data-startup-brand-picture]')).toBeNull()
})

it('paints the team still picture, never the gugu poster, before any module runs', () => {
  setBrand(team)
  localStorage.setItem('gugu.brand.poster', still)
  const boot = mount()
  parseFirstFrameScript()
  expect(boot.querySelector('svg')).toBeNull()
  expect(boot.querySelector<HTMLImageElement>('img[data-startup-brand-picture]')?.src).toBe(still)
})

it('paints nothing rather than gugu when the team has no still picture', () => {
  setBrand(team)
  const boot = mount()
  parseFirstFrameScript()
  expect(boot.childElementCount).toBe(0)
})

it.each([['zh-CN', '别自己做，让 AI 来。'], ['en-US', "Don't do it yourself. Let AI."]])('sets the app own startup line on one line in %s', (locale, line) => {
  const boot = mount()
  startStartupMotion()
  window.dispatchEvent(new CustomEvent(LOCALE_CHANGED_EVENT, { detail: { resolvedLocale: locale } }))
  expect(boot.querySelector('[data-startup-slogan]')!.textContent).toBe(line)
})

for (const [word, label] of [['', '青澜'], ['ACME Apps', 'ACME Apps'], ['Qygj', 'Qygj'], ['</script><b>', '</script><b>']] as const)
  it(`spells the team word in dots with the team slogan: ${label}`, async () => {
    await page.viewport(1280, 840); await reducedMotion(true)
    setBrand({ ...team, word })
    const boot = mount()
    parseFirstFrameScript()
    const handle = startStartupMotion()!
    await handle.frameReady
    expect(handle.frame!.title).toBe(label)
    expect(boot.querySelector('[data-startup-slogan]')!.textContent).toBe(team.slogan)
    const letters = await lettersIn(handle.frame!)
    expect(letters.label).toBe(label)
    expect(letters.pixels).toBeGreaterThan(500)
    expect(letters.clipped).toBe(0)
  })

const svgFile = (fill: string) => new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="${fill}"/></svg>`], { type: 'image/svg+xml' })
/** A team boot: the still first frame is on screen and the edition holds a file. */
function teamBoot(moves: boolean, read: () => Promise<Blob | null>) {
  setBrand(team)
  localStorage.setItem('gugu.brand.poster', still)
  const boot = mount()
  parseFirstFrameScript()
  const spy = vi.fn(read)
  edition.startupPicture.mockReturnValue({ moves, read: spy })
  return { boot, read: spy }
}
const shown = (boot: HTMLElement) => [...boot.querySelectorAll<HTMLImageElement>('[data-startup-brand-picture]')].map(node => node.src.split(':')[0])

it('puts the edition file over the still frame, and draws no dot letters', async () => {
  await page.viewport(1280, 840)
  const { boot, read } = teamBoot(false, async () => svgFile('#1f8a9e'))
  const handle = startStartupMotion({ hold: true })!
  expect(handle.frame).toBeNull()
  expect(shown(boot)).toEqual(['data'])
  await handle.frameReady
  await expect.poll(() => shown(boot)).toEqual(['blob'])
  handle.reveal()
  expect(startStartupMotion()!.frame).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  expect(boot.querySelector('iframe')).toBeNull()
  const box = boot.querySelector('img')!.getBoundingClientRect()
  expect(box.width).toBeCloseTo(1280 * .52, 0)
  const slot = document.createElement('div'); slot.style.cssText = 'width:200px;height:200px'
  document.body.append(slot); added.push(slot)
  expect(claimStartupBrand(slot)).toBeNull()
  expect(hasStartupMotion()).toBe(true)
  commitStartupContent()
  await new Promise(resolve => setTimeout(resolve))
  expect(boot.isConnected).toBe(false)
})

it('leaves a moving picture unread on the still frame with motion turned down', async () => {
  await reducedMotion(true)
  const { boot, read } = teamBoot(true, async () => svgFile('#1f8a9e'))
  await startStartupMotion()!.frameReady
  expect(read).not.toHaveBeenCalled()
  expect(shown(boot)).toEqual(['data'])
})

it.each([
  ['is not here', () => Promise.resolve(null)],
  ['does not open', () => Promise.resolve(new Blob(['not a picture'], { type: 'image/png' }))],
  ['is a video that does not open', () => Promise.resolve(new Blob(['not a video'], { type: 'video/mp4' }))],
  ['cannot be read', () => Promise.reject(new Error('store closed'))],
] as const)('keeps the still frame when the file %s', async (_, file) => {
  const { boot, read } = teamBoot(false, file)
  const handle = startStartupMotion()!
  await handle.frameReady
  await expect.poll(() => read.mock.results[0]?.type).toBeDefined()
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(shown(boot)).toEqual(['data'])
  expect(handle.frame).toBeNull()
  expect(boot.querySelector('[data-startup-slogan]')).not.toBeNull()
})

it('starts with the dot letters when what is stored misses fields', async () => {
  setBrand({ name: '青澜', slogan: null } as unknown as OrganizationBrand)
  await reducedMotion(true)
  mount()
  const handle = startStartupMotion({ initialPhase: 'settled' })!
  await handle.frameReady
  await expect.poll(async () => (await lettersIn(handle.frame!)).pixels).toBeGreaterThan(100)
  expect((await lettersIn(handle.frame!)).label).toBe('青澜')
})
