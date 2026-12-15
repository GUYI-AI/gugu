// @vitest-environment jsdom
// @@@one-retry-layer: a chat file's reads already read again past a dropped line or a busy server inside the transfer
// (retryFileDownload). The preview says their last word at once, rather than reading three more times for about eight
// seconds, and reads again by itself once the link is back. A file its opener hosts (another machine's workspace) has no
// layer below the preview, which still reads it again by itself.
import { createElement, act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../support/testHarness'
import { link } from '@/lib/connection/link'

const read = vi.hoisted(() => ({ error: new Error('unset') as unknown, calls: 0, videos: 0, hold: null as null | Promise<void> }))
const t = vi.hoisted(() => (key: string) => key) // one function: the preview's read effect depends on it
vi.mock('react-i18next', async original => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t }) }))
vi.mock('@/lib/attachmentBytes', async (original) => ({
  ...await original<object>(),
  attachmentBytes: vi.fn(async () => { read.calls++; const held = read.hold; read.hold = null; if (held) await held; throw read.error }),
  videoAddress: vi.fn(async () => { read.videos++; return { videoUrl: `blob:video-${read.videos}`, expiresAt: Date.now() + 3_600_000, renew: async () => { throw new Error('unexpected renewal') }, release: async () => {} } }),
}))
const unreadableHolder = vi.hoisted(() => vi.fn(async (_itemId: string) => null))
vi.mock('@/lib/fileHost', async (original) => ({ ...await original<object>(), useHolderBack: () => undefined, unreadableHolder }))
vi.mock('@/components/preview/file-place', () => ({ useFilePlace: () => null }))

const { MessageFilePreview } = await import('@/components/chat/MessageFilePreview')
const { transferBudgetText } = await import('@/lib/files/transferBudgetText')
let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); read.calls = 0; read.videos = 0; unreadableHolder.mockClear() })
afterEach(() => harness.cleanup())

const settle = () => act(async () => { await new Promise(done => setTimeout(done, 50)) })
const chatFile = { kind: 'file', fileName: 'notes.txt', mimeType: 'text/plain', sizeBytes: 10, source: { kind: 'item', itemId: 'f1' } }
const open = async (error: unknown, file: object = chatFile) => {
  read.error = error
  await harness.render(createElement(MessageFilePreview, { file, onClose() {} } as never))
  await settle()
  return harness.container.textContent ?? ''
}

it('a failure that comes the same way every time is said at once, read once', async () => {
  const text = await open(new Error('File has no media preview'))
  expect(read.calls).toBe(1)
  expect(text).toContain('attachmentView.fileUnavailable')
  expect(text).not.toContain('chatArea.filePreview.retrying')
  // The link coming back does not change it: it is not read again.
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(1)
})

it('a chat file the line failed is said at once, and read again when the link is back', async () => {
  // As desktop main hands back a transfer that ran out of retries: a FileDownloadFailure's code, no status.
  const text = await open(Object.assign(new Error('Attachment cdn failed on files after 90000ms (NETWORK_ERROR): egress timeout'), { code: 'NETWORK_ERROR' }))
  expect(read.calls).toBe(1)
  expect(text).toContain('chatArea.filePreview.interrupted')
  expect(text).not.toContain('chatArea.filePreview.retrying')
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(2)
})

it('a busy server (503) after the transfer\'s own retries is said at once; a refusal (404) offers no reading again', async () => {
  expect(await open(Object.assign(new Error('busy'), { status: 503 }))).toContain('chatArea.filePreview.serviceUnavailable')
  expect(read.calls).toBe(1)
  harness.cleanup(); harness = createReactHarness(); read.calls = 0
  await open(Object.assign(new Error('not found'), { status: 404 }))
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(1)
})

it('a file its opener hosts is still read again by itself: there is no transfer layer below the preview', async () => {
  let hostedReads = 0
  const hosted = { kind: 'file', fileName: 'plan.txt', mimeType: 'text/plain', sizeBytes: 10,
    source: { kind: 'hosted', key: 'plan', read: async () => { hostedReads++; throw new Error('interrupted') } } }
  const text = await open(null, hosted)
  expect(hostedReads).toBe(1)
  expect(text).toContain('chatArea.filePreview.retrying')
})

it('a chat file the line fails after the link already came back is read again at once', async () => {
  // The transfer is still spending its retries when the link comes back; its last word arrives after that.
  const last = Promise.withResolvers<void>()
  read.hold = last.promise
  await open(Object.assign(new Error('Attachment cdn failed (NETWORK_ERROR): fetch failed'), { code: 'NETWORK_ERROR' }))
  expect(read.calls).toBe(1)
  await act(async () => { link.os(false); link.os(true) })
  await act(async () => { last.resolve() })
  await settle()
  expect(read.calls).toBe(2)
})

it('this computer offline is said as such, and read again when the link is back', async () => {
  const text = await open(Object.assign(new Error('Attachment metadata failed on backend after 3ms (OFFLINE): offline'), { code: 'OFFLINE' }))
  expect(read.calls).toBe(1)
  expect(text).toContain('chatArea.filePreview.offline')
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(2)
})

it('a link that came back and broke again during the read is not read again while it is still down', async () => {
  const last = Promise.withResolvers<void>()
  read.hold = last.promise
  await open(Object.assign(new Error('Attachment cdn failed (NETWORK_ERROR): fetch failed'), { code: 'NETWORK_ERROR' }))
  await act(async () => { link.os(false); link.os(true); link.os(false) })
  await act(async () => { last.resolve() })
  await settle()
  expect(read.calls).toBe(1)
  await act(async () => { link.os(true) })
  await settle()
  expect(read.calls).toBe(2)
})

it('a streamed video the line stopped (its link still valid) is said as the line\'s, and plays on from there once the link is back', async () => {
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v1' } })
  expect(read.videos).toBe(1)
  const video = harness.container.querySelector('video')!
  Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
  Object.defineProperty(video, 'currentTime', { value: 4.5, writable: true, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('error')) })
  await settle()
  expect(harness.container.textContent).toContain('chatArea.filePreview.interrupted')
  expect(harness.container.textContent).not.toContain('attachmentView.fileUnavailable')
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.videos).toBe(2)
  const again = harness.container.querySelector('video')!
  Object.defineProperty(again, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { again.dispatchEvent(new Event('loadedmetadata')) })
  expect(again.currentTime).toBe(4.5)
  // A second stop plays on from its own place, not the first one's.
  Object.defineProperty(again, 'error', { value: { code: 2 }, configurable: true })
  again.currentTime = 22
  await act(async () => { again.dispatchEvent(new Event('error')) })
  await settle()
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.videos).toBe(3)
  const third = harness.container.querySelector('video')!
  Object.defineProperty(third, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { third.dispatchEvent(new Event('loadedmetadata')) })
  expect(third.currentTime).toBe(22)
  // Used once: a later load of the same element (a renewed link) is not moved by it.
  third.currentTime = 30
  await act(async () => { third.dispatchEvent(new Event('loadedmetadata')) })
  expect(third.currentTime).toBe(30)
})

it('a streamed video whose expired link could not be renewed over a dropped line plays on from where it stopped', async () => {
  const { videoAddress } = await import('@/lib/attachmentBytes')
  vi.mocked(videoAddress).mockImplementationOnce(async () => { read.videos++; return { videoUrl: 'blob:expired', expiresAt: 0, renew: async () => { throw Object.assign(new Error('fetch failed'), { code: 'NETWORK_ERROR' }) }, release: async () => {}, sha256: null } })
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v2' } })
  const video = harness.container.querySelector('video')!
  Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
  Object.defineProperty(video, 'currentTime', { value: 9, writable: true, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('error')) })
  await settle()
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.videos).toBe(2)
  const again = harness.container.querySelector('video')!
  Object.defineProperty(again, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { again.dispatchEvent(new Event('loadedmetadata')) })
  expect(again.currentTime).toBe(9)
})

it('a video that stops again before it knew its place keeps the place it was to start from, not 0', async () => {
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v3' } })
  const stop = async (video: HTMLVideoElement, at: number) => {
    Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
    Object.defineProperty(video, 'currentTime', { value: at, writable: true, configurable: true })
    await act(async () => { video.dispatchEvent(new Event('error')) })
    await settle()
    await act(async () => { link.os(false); link.os(true) })
    await settle()
  }
  await stop(harness.container.querySelector('video')!, 7)
  // No metadata yet (readyState 0): it stops at 0 as the element counts, but it was to start at 7.
  await stop(harness.container.querySelector('video')!, 0)
  expect(read.videos).toBe(3)
  const last = harness.container.querySelector('video')!
  Object.defineProperty(last, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { last.dispatchEvent(new Event('loadedmetadata')) })
  expect(last.currentTime).toBe(7)
})

it.each(['account', 'group', 'global'])('a used-up %s download allowance (429) is said as that, with nothing to read again', async (scope) => {
  // As the server answers file-download, and as desktop main hands it back (status and code kept across IPC).
  const text = await open(Object.assign(new Error('attachments/file-download: File transfer account download quota is exhausted'), { status: 429, code: `${scope}_download_full` }))
  expect(read.calls).toBe(1)
  expect(text).toContain(transferBudgetText({ code: `${scope}_download_full` })!)
  expect(text).not.toContain('attachmentView.fileUnavailable')
  expect(text).not.toContain('chatArea.filePreview.readAgain')
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.calls).toBe(1)
})

it('a played video whose renewed link reloads into nothing while offline (MEDIA_ERR_SRC_NOT_SUPPORTED) is the line\'s, and plays on from its stop', async () => {
  // As on the desktop's second drop: the link expired, its renewal answered, the element reloaded from byte 0 offline.
  const { videoAddress } = await import('@/lib/attachmentBytes')
  vi.mocked(videoAddress).mockImplementationOnce(async () => { read.videos++; return { videoUrl: 'blob:expired', expiresAt: 0, renew: async () => ({ videoUrl: 'blob:renewed', expiresAt: Date.now() + 3_600_000 }), release: async () => {}, sha256: null } })
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v4' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) }) // it played here
  Object.defineProperty(video, 'readyState', { value: 4, configurable: true })
  Object.defineProperty(video, 'currentTime', { value: 120, writable: true, configurable: true })
  Object.defineProperty(video, 'error', { value: { code: 2 }, configurable: true })
  await act(async () => { link.os(false); video.dispatchEvent(new Event('error')) })
  await settle()
  // The renewed link loads nothing offline: no source, nothing known of its place yet.
  Object.defineProperty(video, 'readyState', { value: 0, configurable: true })
  video.currentTime = 0
  Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('error')) })
  await settle()
  expect(harness.container.textContent).toContain('chatArea.filePreview.offline')
  expect(harness.container.textContent).not.toContain('attachmentView.fileUnavailable')
  await act(async () => { link.os(true) })
  await settle()
  expect(read.videos).toBe(2)
  const again = harness.container.querySelector('video')!
  Object.defineProperty(again, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { again.dispatchEvent(new Event('loadedmetadata')) })
  expect(again.currentTime).toBe(120)
})

it('a video that never played here and fails as no source while online is still said as a file that cannot be shown', async () => {
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v5' } })
  const video = harness.container.querySelector('video')!
  Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('error')) })
  await settle()
  expect(harness.container.textContent).not.toContain('chatArea.filePreview.offline')
  expect(harness.container.textContent).not.toContain('chatArea.filePreview.interrupted')
})

const renewing = (renew: () => Promise<{ videoUrl: string; expiresAt: number }>) => async () => {
  const { videoAddress } = await import('@/lib/attachmentBytes')
  vi.mocked(videoAddress).mockImplementationOnce(async () => { read.videos++; return { videoUrl: 'blob:expired', expiresAt: 0, renew, release: async () => {}, sha256: null } })
}
const failWith = async (video: HTMLVideoElement, code: number, readyState = 4) => {
  Object.defineProperty(video, 'readyState', { value: readyState, configurable: true })
  Object.defineProperty(video, 'error', { value: { code }, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('error')) })
  await settle()
}

it('a link that came back between the renewed link going in and its load failing reads again at once, not on a later return', async () => {
  await renewing(async () => ({ videoUrl: 'blob:renewed', expiresAt: Date.now() + 3_600_000 }))()
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v6' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  Object.defineProperty(video, 'currentTime', { value: 50, writable: true, configurable: true })
  await act(async () => { link.os(false) })
  await failWith(video, 2) // the expired link is renewed while offline: the renewed load begins with the line down
  await act(async () => { link.os(true) }) // the only return, before the renewed load says it got nothing
  await settle()
  expect(read.videos).toBe(1)
  await failWith(video, 4, 0)
  expect(read.videos).toBe(2)
})

it('a renewed link whose answer no player plays, on a line that never broke, is said as a file that cannot be shown', async () => {
  await renewing(async () => ({ videoUrl: 'blob:qtrle', expiresAt: Date.now() + 3_600_000 }))()
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v7' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) }) // a version that played
  await failWith(video, 2) // renewed online
  await failWith(video, 4, 0)
  expect(harness.container.textContent).not.toContain('chatArea.filePreview.offline')
  expect(harness.container.textContent).not.toContain('chatArea.filePreview.interrupted')
})

it('a renewal that answers after another file opened moves nothing of the new file', async () => {
  let answer!: (value: { videoUrl: string; expiresAt: number }) => void
  await renewing(() => new Promise(resolve => { answer = resolve }))()
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v8' } })
  const video = harness.container.querySelector('video')!
  Object.defineProperty(video, 'currentTime', { value: 77, writable: true, configurable: true })
  await failWith(video, 2)
  await open(null, { kind: 'file', fileName: 'other.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v9' } })
  await act(async () => { answer({ videoUrl: 'blob:late', expiresAt: Date.now() + 3_600_000 }) })
  await settle()
  const other = harness.container.querySelector('video')!
  Object.defineProperty(other, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { other.dispatchEvent(new Event('loadedmetadata')) })
  expect(other.currentTime).toBe(0)
})

it('a return that came while a load ran is read again for once, even after that load played and then failed on the line', async () => {
  await renewing(async () => ({ videoUrl: 'blob:renewed', expiresAt: Date.now() + 3_600_000 }))()
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v10' } })
  const video = harness.container.querySelector('video')!
  Object.defineProperty(video, 'currentTime', { value: 30, writable: true, configurable: true })
  await act(async () => { link.os(false) })
  await failWith(video, 2) // renewed while offline
  await act(async () => { link.os(true) }) // the only return
  await settle()
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) }) // a playable prefix came: it plays
  await failWith(video, 2) // then that range fails, the link still up
  expect(read.videos).toBe(2)
  // The return is spent: the read it started failing the same way waits for a newer return.
  const again = harness.container.querySelector('video')!
  await failWith(again, 2)
  expect(read.videos).toBe(2)
})

it('a video on this machine that no player plays is its format, whatever the link says', async () => {
  const { videoAddress } = await import('@/lib/attachmentBytes')
  vi.mocked(videoAddress).mockImplementationOnce(async () => { read.videos++; return { videoUrl: 'blob:local-qtrle', expiresAt: Infinity, release: async () => {}, sha256: null } })
  await open(null, { kind: 'file', fileName: 'clip.mov', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v11' } })
  link.socketEnded(true, link.proofs()) // the socket fell: the link is unknown, nothing was refused
  try {
    await failWith(harness.container.querySelector('video')!, 4, 0)
    expect(harness.container.textContent).not.toContain('chatArea.filePreview.offline')
    expect(harness.container.textContent).not.toContain('chatArea.filePreview.interrupted')
  } finally { link.os(true) }
})

const playing = (video: HTMLVideoElement, at: number, readyState: number) => {
  Object.defineProperty(video, 'paused', { value: false, configurable: true })
  Object.defineProperty(video, 'ended', { value: false, configurable: true })
  Object.defineProperty(video, 'readyState', { value: readyState, configurable: true })
  Object.defineProperty(video, 'currentTime', { value: at, writable: true, configurable: true })
}

it('a streamed video that runs out of what it has while offline (its range hangs without an error) says offline, and plays on from there once back', async () => {
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v12' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  playing(video, 33, 2)
  await act(async () => { link.os(false); video.dispatchEvent(new Event('waiting')) })
  await settle()
  expect(harness.container.textContent).toContain('chatArea.filePreview.offline')
  await act(async () => { link.os(true) })
  await settle()
  expect(read.videos).toBe(2) // a fresh link: the old one may have expired
  const again = harness.container.querySelector('video')!
  Object.defineProperty(again, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { again.dispatchEvent(new Event('loadedmetadata')) })
  expect(again.currentTime).toBe(33)
})

it('a streamed video still stuck when the link comes back is read again from its stop; one playing on is left alone', async () => {
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v13' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  playing(video, 50, 4) // plenty buffered: a return changes nothing
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.videos).toBe(1)
  playing(video, 61, 2) // the line died without a word (the link never said down while it waited)
  await act(async () => { link.os(false); link.os(true) })
  await settle()
  expect(read.videos).toBe(2)
  const again = harness.container.querySelector('video')!
  Object.defineProperty(again, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { again.dispatchEvent(new Event('loadedmetadata')) })
  expect(again.currentTime).toBe(61)
})

it('a streamed load that began with the link in doubt and got nothing is said unavailable, and read again once on the next return', async () => {
  link.socketEnded(true, link.proofs()) // the link in doubt before the load begins
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v14' } })
  const video = harness.container.querySelector('video')!
  Object.defineProperty(video, 'currentTime', { value: 0, writable: true, configurable: true })
  await failWith(video, 4, 0)
  expect(harness.container.textContent).toContain('attachmentView.fileUnavailable')
  expect(read.videos).toBe(1)
  await act(async () => { link.os(true) }) // the line proven again
  await settle()
  expect(read.videos).toBe(2)
  // Got nothing again on a line that stays up: it stays said, no return comes to read it again.
  await failWith(harness.container.querySelector('video')!, 4, 0)
  expect(read.videos).toBe(2)
})

it('a wait queued behind a pause is no stop of the line\'s: the paused video stays, and is not read again', async () => {
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v15' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  playing(video, 1.21, 2)
  Object.defineProperty(video, 'paused', { value: true, configurable: true })
  await act(async () => { link.os(false); video.dispatchEvent(new Event('waiting')) })
  await settle()
  expect(harness.container.textContent).not.toContain('chatArea.filePreview.offline')
  await act(async () => { link.os(true) })
  await settle()
  expect(read.videos).toBe(1)
  expect(harness.container.querySelector('video')).toBe(video)
})

it.each([true, false])('a video read again from its stop plays on only if the person had it playing (playing=%s), whatever a failed replacement says', async (wasPlaying) => {
  await renewing(async () => ({ videoUrl: 'blob:renewed', expiresAt: Date.now() + 3_600_000 }))()
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: wasPlaying ? 'v16' : 'v17' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  playing(video, 0.33, 4)
  Object.defineProperty(video, 'paused', { value: !wasPlaying, configurable: true })
  await act(async () => { video.dispatchEvent(new Event(wasPlaying ? 'play' : 'pause')) }) // what the person did
  await act(async () => { link.os(false) })
  await failWith(video, 2) // the expired link is renewed
  // The renewed load got nothing: a pause of the element that failed is the browser's, whatever was wanted.
  Object.defineProperty(video, 'paused', { value: true, configurable: true })
  Object.defineProperty(video, 'readyState', { value: 0, configurable: true })
  Object.defineProperty(video, 'error', { value: { code: 4 }, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('pause')) })
  await failWith(video, 4, 0)
  await act(async () => { link.os(true) })
  await settle()
  expect(read.videos).toBe(2)
  const again = harness.container.querySelector('video')!
  expect(again.autoplay).toBe(wasPlaying)
  const pause = vi.spyOn(again, 'pause').mockImplementation(() => {})
  Object.defineProperty(again, 'currentTime', { value: 0, writable: true, configurable: true })
  await act(async () => { again.dispatchEvent(new Event('loadedmetadata')) })
  expect(again.currentTime).toBe(0.33)
  expect(pause).toHaveBeenCalledTimes(wasPlaying ? 0 : 1)
})

it('a play pressed while the link renews counts: the video read again from its stop plays on', async () => {
  let answer!: (value: { videoUrl: string; expiresAt: number }) => void
  await renewing(() => new Promise(resolve => { answer = resolve }))()
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v18' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  playing(video, 0.341, 4)
  Object.defineProperty(video, 'paused', { value: true, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('pause')) }) // paused first
  await act(async () => { link.os(false) })
  await failWith(video, 2) // the expired link renews; its answer is still on its way
  await act(async () => { video.dispatchEvent(new Event('play')) }) // the person presses play meanwhile
  await act(async () => { answer({ videoUrl: 'blob:renewed', expiresAt: Date.now() + 3_600_000 }) })
  await settle()
  await failWith(video, 4, 0) // the renewed load gets nothing
  await act(async () => { link.os(true) })
  await settle()
  expect(read.videos).toBe(2)
  expect(harness.container.querySelector('video')!.autoplay).toBe(true)
})

it('a pause pressed on the renewed source before it loaded anything (no error yet) counts: the video read again stays paused', async () => {
  await renewing(async () => ({ videoUrl: 'blob:renewed', expiresAt: Date.now() + 3_600_000 }))()
  await open(null, { kind: 'file', fileName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 250_000_000, source: { kind: 'item', itemId: 'v19' } })
  const video = harness.container.querySelector('video')!
  await act(async () => { video.dispatchEvent(new Event('loadedmetadata')) })
  playing(video, 0.327, 4)
  await act(async () => { link.os(false) })
  await failWith(video, 2) // renewed: the new source has sent nothing yet
  Object.defineProperty(video, 'readyState', { value: 0, configurable: true })
  Object.defineProperty(video, 'error', { value: null, configurable: true })
  await act(async () => { video.dispatchEvent(new Event('play')); video.dispatchEvent(new Event('pause')) }) // space, space
  await failWith(video, 4, 0)
  await act(async () => { link.os(true) })
  await settle()
  expect(read.videos).toBe(2)
  expect(harness.container.querySelector('video')!.autoplay).toBe(false)
})
