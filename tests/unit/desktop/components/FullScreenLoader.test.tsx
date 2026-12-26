// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { deferStartupMotion, discardStartupMotion, startStartupMotion, hasStartupMotion } from '../../../../apps/desktop/src/lib/startup-motion'
/**
 * ⚠️ 这一条文件**要真播放器**。
 *
 * `tests/support/setup.ts` 默认把 lottie 桩掉(理由见 `tests/support/lottie-player-stub.ts` 的抬头:
 * 模块级定时器关不掉,会活过 jsdom 拆除,把与它无关的 job 判红)。但**本文件的判据正是「动画真的
 * 挂上去了」** —— 下面那句 `querySelector('svg')` 只在播放器起不来时才会红。对着替身断言的话,
 * 这条判据对"播放器起不来"永远为真,等于把它测的那件事取消掉。
 * ⇒ 只在这里退回真身;别的 jsdom 测试没有这个需要,也就不该付那个残留的代价。
 *
 * ⚠️ 这里写的说明符必须与桩那侧**一字不差** —— 两边都靠 vitest 别名表里那一条解析到同一个
 *    绝对路径(见 vitest.config.ts)。任何一侧改成别的写法,出口就静默失效:桩仍然生效,
 *    而本文件的真渲染判据当场红。
 */
vi.unmock('lottie-web/build/player/lottie_light')
/**
 * ⚠️ 在**真播放器被 import 之前**把 jsdom 的 `readyState` 定成 `complete`。
 *
 * 这不是无关的样板:真播放器模块顶层那条 `setInterval(checkReady, 100)` 的**唯一**自我清除条件
 * 就是 `document.readyState === 'complete'`(lottie_light.js:4440)。定成 complete,它第一次 tick
 * 就自己撤掉;不定,它在本文件里永远撤不掉 —— 那正是 #5237 的残留。
 */
/**
 * ⚠️ 但「第一次 tick 就撤掉」要那一 tick **落在本文件结束之前**:本文件的用例只要几十毫秒(CI 实测 76ms),
 * 跑完 jsdom 就拆了;tick 晚到(负载高时事件循环把它推后)就落在拆除之后,读 `document` 抛
 * ReferenceError,整片单测判红(GUYI-AI/gugu#106 的 CI)。所以这里记下那一条轮询,用例结尾等它真的撤掉。
 *
 * ⚠️ 记 setInterval 用直通的 vi.spyOn,❌ 别换成自己写的替身再去调真的 setInterval:file-start-reset.ts 按
 *    「调 setInterval 的那一帧」判断计时器是谁的(穿过 vitest 的 spy 看)。替身挡在中间,这期间排的每个计时器
 *    都算成本文件的,连 jsdom 驱动 requestAnimationFrame 的那个也算;下一个文件开头把它撤了,而真播放器的帧回调
 *    还挂着,jsdom 就不再起新的计时器 —— 同一 worker 之后的 rAF 全都不跑(Q-0167:overlayOcclusion.test
 *    在 gugu#6070 的 CI 里等了 1368 s)。
 */
const readiness = vi.hoisted(() => {
  Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true })
  const intervals = vi.spyOn(globalThis, 'setInterval')
  // The harness restores mocks inside the case; the calls recorded until then stay readable.
  const checkReady = () => {
    const at = intervals.mock.calls.findIndex(([handler]) => typeof handler === 'function' && handler.name === 'checkReady')
    return at < 0 ? undefined : intervals.mock.results[at]?.value
  }
  let markCleared = () => {}
  const cleared = new Promise<void>((resolve) => (markCleared = resolve))
  const realClearInterval = globalThis.clearInterval
  vi.stubGlobal('clearInterval', (handle?: Parameters<typeof clearInterval>[0]) => {
    if (handle !== undefined && handle === checkReady()) markCleared()
    realClearInterval(handle)
  })
  return { cleared, found: () => checkReady() !== undefined }
})
import { FullScreenLoader } from '../../../../apps/desktop/src/components/FullScreenLoader'
import { PageWait } from '../../../../apps/desktop/src/lib/loading/PageWait'
import { PAGE_WAIT_FOLLOW_LIMIT_MS, useFollowPageWait, usePageWaitHold } from '../../../../apps/desktop/src/lib/loading/pageWaitHold'
import { awaitPending } from '../../../support/awaitFact'
import { createReactHarness } from '../../../support/testHarness'
import { cancelPendingFromEarlierFiles } from '../../../support/cancelPendingFromEarlierFiles'
describe('FullScreenLoader', () => {
  it('非首启的整屏等待继续使用全产品统一的加载态', async () => {
    const harness = createReactHarness()
    await harness.render(<><FullScreenLoader /><PageWait /></>)
    expect(harness.container.querySelector('[data-testid="full-screen-loader"]')).not.toBeNull()
    const indicator = harness.container.querySelector('[data-testid="loading-indicator"]')
    expect(indicator).not.toBeNull()
    expect(indicator?.getAttribute('data-gg-loading')).toBe('page')
    expect(
      harness.container.querySelector('[data-testid="loading-indicator-canvas"] svg')
    ).not.toBeNull()
    harness.cleanup()
    // 没记到那条轮询(播放器换了写法)就当场红,❌ 在下面那句上无限等。
    expect(readiness.found()).toBe(true)
    await awaitPending('真 lottie 播放器的 checkReady 轮询自己撤掉', readiness.cleared)
  })

  it('在启动宿主持有期间只显示字标，OFF时立即恢复原播放器', async () => {
    const host = document.createElement('div')
    host.setAttribute('data-gugu-boot', '')
    document.body.append(host)
    deferStartupMotion()
    const harness = createReactHarness()
    try {
      await harness.render(<><FullScreenLoader /><PageWait /></>)
      expect(harness.container.querySelector('[data-testid="loading-indicator"]')).toBeNull()
      expect(harness.container.querySelector('[data-testid="full-screen-loader"]')?.getAttribute('aria-busy')).toBe('true')
      await act(async () => { discardStartupMotion() })
      // No business state change or explicit rerender is supplied here.
      const indicator = harness.container.querySelector('[data-testid="loading-indicator"]')
      expect(indicator).not.toBeNull()
      expect(indicator?.getAttribute('data-gg-loading')).toBe('page')
      expect(harness.container.querySelector('[data-testid="loading-indicator-canvas"] svg')).not.toBeNull()
      expect(document.querySelector('[data-gugu-boot]')).toBeNull()
    } finally { harness.cleanup(); discardStartupMotion() }
  })

  it('字标当前帧出错时保留拒绝原因并立即恢复原播放器', async () => {
    const host = document.createElement('div')
    host.setAttribute('data-gugu-boot', '')
    host.style.color = 'rgb(26, 28, 31)'; host.style.backgroundColor = 'white'
    document.body.append(host)
    const handle = startStartupMotion()!
    const failed = expect(handle.frameReady).rejects.toThrow('brand renderer failed')
    const harness = createReactHarness()
    try {
      await harness.render(<><FullScreenLoader /><PageWait /></>)
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', {
          source: handle.frame!.contentWindow,
          data: { type: 'gugu-startup-error', attemptId: handle.frame!.name.slice('gugu-startup-'.length), message: 'brand renderer failed' },
        }))
      })
      await failed
      expect(hasStartupMotion()).toBe(false)
      expect(document.querySelector('[data-gugu-boot]')).toBeNull()
      expect(harness.container.querySelector('[data-testid="loading-indicator-canvas"] svg')).not.toBeNull()
    } finally { harness.cleanup(); discardStartupMotion() }
  })

  it('keeps one mark while the stages of one wait replace each other', async () => {
    const harness = createReactHarness()
    const NextStage = () => { usePageWaitHold(true); return null }
    const marks = () => harness.container.querySelectorAll('[data-testid="loading-indicator"]')
    try {
      await harness.render(<><FullScreenLoader /><PageWait /></>)
      const first = marks()[0]
      expect(first?.getAttribute('data-gg-loading')).toBe('page')
      await harness.render(<><NextStage /><PageWait /></>)
      expect(marks()).toHaveLength(1)
      expect(marks()[0]).toBe(first) // the same element, so its animation runs on
      await harness.render(<PageWait />)
      expect(marks()).toHaveLength(0)
    } finally { harness.cleanup() }
  })

  it('a stage that follows the wait keeps it only so long, so what never finishes does not keep the window', async () => {
    const harness = createReactHarness()
    const Stage = () => <div data-holds={useFollowPageWait(true) || undefined} />
    const mark = () => harness.container.querySelector('[data-testid="loading-indicator"]')
    await harness.render(<><FullScreenLoader /><PageWait /></>)
    vi.useFakeTimers()
    try {
      await harness.render(<><Stage /><PageWait /></>)
      expect(mark()).not.toBeNull()
      expect(harness.container.querySelector('.gg-page-wait')?.classList.contains('gg-window-layer')).toBe(true)
      await act(async () => { vi.advanceTimersByTime(PAGE_WAIT_FOLLOW_LIMIT_MS) })
      expect(mark()).toBeNull()
      expect(harness.container.querySelector('[data-holds]')).toBeNull()
    } finally { harness.cleanup(); vi.useRealTimers() }
  })

  // Q-0167: what the next file of this worker starts from. file-start-reset first cancels what this file scheduled;
  // jsdom must still run an animation frame after that (❌ the real player's frame callback left waiting on a timer
  // that was cancelled as this file's, and no frame ever again in the worker).
  it('the next file in this worker still gets animation frames', async () => {
    cancelPendingFromEarlierFiles()
    const frame = new Promise<string>((resolve) => requestAnimationFrame(() => resolve('a frame')))
    const none = new Promise<string>((resolve) => setTimeout(() => resolve('no frame within 2 s'), 2_000))
    expect(await Promise.race([frame, none])).toBe('a frame')
  })
})
