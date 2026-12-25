import { afterEach, expect, it, vi } from 'vitest'
import { cdp, page } from 'vitest/browser'
import indexDocument from '../../../../../index.html?raw'
import poster from '../../../../lib/startup-motion-poster.svg?raw'
import { LOCALE_CHANGED_EVENT } from '../../../../../shared/locale'
import { setBrand, type OrganizationBrand } from '../../../../lib/brand'
import { startStartupMotion, claimStartupBrand, commitStartupContent, discardStartupMotion, hasStartupMotion } from '../../../../lib/startup-motion'

// The edition's own picture: the personal edition has none, so one is stood in for the closed edition here.
const edition = vi.hoisted(() => ({ startBrandStartup: vi.fn((_host: HTMLElement) => false) }))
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
  edition.startBrandStartup.mockReset().mockReturnValue(false)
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

it('shows the edition picture in place of the dot letters until content is ready', async () => {
  await page.viewport(1280, 840)
  setBrand(team)
  localStorage.setItem('gugu.brand.poster', still)
  const boot = mount()
  parseFirstFrameScript()
  edition.startBrandStartup.mockReturnValue(true)
  const handle = startStartupMotion({ hold: true })!
  expect(handle.frame).toBeNull()
  await handle.frameReady
  handle.reveal()
  expect(startStartupMotion()!.frame).toBeNull()
  expect(edition.startBrandStartup).toHaveBeenCalledTimes(1)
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

it('starts with the dot letters when what is stored misses fields', async () => {
  setBrand({ name: '青澜', slogan: null } as unknown as OrganizationBrand)
  await reducedMotion(true)
  mount()
  const handle = startStartupMotion({ initialPhase: 'settled' })!
  await handle.frameReady
  await expect.poll(async () => (await lettersIn(handle.frame!)).pixels).toBeGreaterThan(100)
  expect((await lettersIn(handle.frame!)).label).toBe('青澜')
})

it('starts with the dot letters when the edition fails to draw its picture', async () => {
  edition.startBrandStartup.mockImplementation((host: HTMLElement) => {
    host.append(document.createElement('video'))
    throw new Error('no picture')
  })
  const boot = mount()
  const handle = startStartupMotion({ initialPhase: 'settled' })!
  await handle.frameReady
  expect(handle.frame).not.toBeNull()
  expect(boot.querySelector('video')).toBeNull()
  expect(boot.querySelector('[data-startup-slogan]')).not.toBeNull()
})

