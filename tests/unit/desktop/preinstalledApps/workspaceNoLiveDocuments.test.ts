// @vitest-environment jsdom
// An installation without the document service (no `collab_files`) refuses `files.open` of a document with
// `unavailable` / `detail.reason: 'no-live-documents'`. The Files App says so, offers no Retry, and does not open the
// file again at every context change (a walk saw 33 opens in 10 s, one per layout report).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { importPageScript } from '../../../support/pageScript'
import { until } from '../../../support/awaitCondition'

const context = (name: string, width = 800) => ({
  chat: { id: 'chat-1', name: 'G', kind: 'group', groupId: 'chat-1' }, file: { chat: 'chat-1', id: name },
  viewState: { width }, navigation: { canBack: true, canForward: false },
  locale: 'en', capabilities: ['files:read'],
})
const refusal = (name: string) => Object.assign(new Error(`${name}: live documents need the document service, which this installation does not run`), {
  code: 'unavailable', detail: { reason: 'no-live-documents' },
})
let changeContext: (ctx: ReturnType<typeof context>) => Promise<void> | void
const gugu = {
  setTabTitle: vi.fn(async () => {}),
  getContext: vi.fn(async () => context('notes.md')),
  onContextChanged: vi.fn((listener: typeof changeContext) => { changeContext = listener; return () => {} }),
  onLink: vi.fn(() => () => {}),
  navigation: { go: vi.fn(async (_delta: number) => true) },
  files: {
    viewPreferences: vi.fn(async () => ({ showAppData: false })),
    onChanged: vi.fn(() => () => {}),
    open: vi.fn(async ({ id }: { id: string }) => { throw refusal(id) }),
  },
}

const element = (id: string) => document.getElementById(id) as HTMLElement
let leavePage = () => {}
beforeAll(async () => {
  const html = readFileSync(resolve('apps/desktop/preinstalled-apps/workspace/index.html'), 'utf8')
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
  vi.stubGlobal('gugu', gugu)
  // @ts-expect-error — The preinstalled App runs as unbundled JS.
  leavePage = await importPageScript(() => import('../../../../apps/desktop/preinstalled-apps/workspace/app.js'))
})
afterAll(() => {
  leavePage()
  vi.unstubAllGlobals()
})

it('says the installation has no live documents, with no Retry', async () => {
  await until('refusal shown', () => !element('doc-message').hidden && element('doc-message').textContent !== '')
  expect(element('doc-message').textContent).toBe("This Gugu installation doesn't run the document service, so documents can't be opened here.")
  expect(element('doc-message').querySelector('button')).toBeNull()
})

it('does not open the refused file again when only the context changes', async () => {
  const opened = gugu.files.open.mock.calls.length
  expect(opened).toBe(1)
  for (const width of [801, 802, 803, 804, 805]) await changeContext(context('notes.md', width))
  expect(gugu.files.open).toHaveBeenCalledTimes(opened)
  // Handed another file, it opens that one.
  await changeContext(context('other.md'))
  await until('other file asked', () => gugu.files.open.mock.calls.length === opened + 1)
  expect(gugu.files.open.mock.calls.at(-1)?.[0]).toMatchObject({ id: 'other.md' })
})
