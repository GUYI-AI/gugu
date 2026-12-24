// @vitest-environment jsdom
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { followRendererSession } from '@/lib/replica'
import { commitRef } from '@shared/core/git/utils'
import { STAGED_REF } from '@shared/core/git/types'
import { DiffTabResource } from '@renderer/features/sessions/diff-view/stores/diff-tab-resource'
import { diskDiffReading } from '@renderer/features/sessions/diff-view/main-panel/disk-diff-reading'
import { DiffFileRenderer } from '@renderer/features/sessions/diff-view/main-panel/diff-file-renderer'
import { DiffToolbar } from '@renderer/features/sessions/diff-view/main-panel/diff-toolbar'
import { EDITOR_CONFIRM_FILE_BYTES } from '@renderer/lib/editor/file-size-limits'
import { buildModelUri } from '@renderer/lib/text-model/model-uri'
import { modelRegistry } from '@renderer/lib/text-model/model-registry'
import { until } from '../../support/awaitCondition'

const { readFile, getFileAtIndex, watch, unwatch } = vi.hoisted(() => ({
  watch: vi.fn(async (_project: string, _request: unknown, _id: string) => {}),
  unwatch: vi.fn(async (_project: string, _id: string) => {}),
  readFile: vi.fn(async (..._args: unknown[]) => ({ success: true, data: { content: 'current disk', truncated: false, totalSize: 12 } })),
  getFileAtIndex: vi.fn(async () => ({ success: true, data: { content: 'original' } })),
}))
vi.mock('@renderer/features/sessions/workspace-backend/workspace-backend', () => ({
  workspaceRpc: () => ({ files: { readFile, watch, unwatch }, gitWorktree: { getFileAtIndex } }),
  workspaceBackend: vi.fn(),
}))
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useWorkspaceId: () => 'w', useSessionViewContext: () => ({ projectId: 'p' }),
  useWorkspaceSurface: () => ({ diffView: { diffStyle: 'unified' } }),
  useWorkspace: () => ({ path: '/fixture' }),
}))
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: (key: string) => key }))
vi.mock('@renderer/localization/use-session-messages', () => {
  const messages = { translate: (key: string) => key }
  return { useSessionMessages: () => messages }
})
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }))
vi.mock('@renderer/lib/hooks/useTheme', () => ({ useTheme: () => ({ effectiveTheme: 'emlight' }) }))
vi.mock('@renderer/lib/codemirror/languages', () => ({ loadLanguage: async () => null }))
vi.mock('@renderer/lib/codemirror/diff-controller', () => ({
  createDiffController({ parent, modified }: { parent: HTMLElement; modified: { getValue(): string } }) {
    parent.textContent = modified.getValue()
    return { destroy() {}, snapshot: () => ({}), setDark() {} }
  },
}))
vi.mock('@renderer/lib/editor/html-renderer', () => ({ HtmlContentRenderer: () => null }))
vi.mock('@renderer/lib/ui/markdown-renderer', () => ({ MarkdownRenderer: ({ content }: { content: string }) => <span>{content}</span> }))
vi.mock('@renderer/features/sessions/diff-view/main-panel/image-diff-view', () => ({ ImageDiffView: () => null }))
vi.mock('@renderer/utils/logger', () => ({ log: { error: vi.fn(), warn: vi.fn() } }))
vi.mock('@/lib/userFacingError', () => ({ messageForUser: () => '' }))
vi.mock('@/lib/loading/LoadingIndicator', () => ({ LoadingIndicator: () => null }))
vi.mock('@/lib/icons', () => ({ AlignJustify: () => null, Columns2: () => null, CircleAlert: () => null }))

const host = document.createElement('div')
let root: ReturnType<typeof createRoot>
function show(path: string) {
  const tab = new DiffTabResource('change', { path, diffGroup: 'disk', originalRef: commitRef('HEAD') })
  flushSync(() => root.render(<><DiffToolbar tab={tab} /><DiffFileRenderer tab={tab} /></>))
  return tab
}

function mount(path: string) {
  document.body.appendChild(host)
  root = createRoot(host)
  return show(path)
}

const retry = () => host.querySelector<HTMLButtonElement>('[data-read-failed] button')
const editor = () => host.querySelector('.cm-diff')?.textContent

beforeEach(() => {
  followRendererSession('SIGNED_IN', 'disk-diff-test-account')
})

afterEach(() => {
  root.unmount()
  expect(unwatch.mock.calls).toEqual(watch.mock.calls.map(([project, , id]) => [project, id]))
  watch.mockClear()
  unwatch.mockClear()
  host.remove()
  followRendererSession('SIGNED_OUT', null)
  readFile.mockReset()
  getFileAtIndex.mockClear()
})

async function settle(tab: DiffTabResource) {
  const uri = buildModelUri('workspace:w', tab.path)
  await until('both sides settled', () => retry() !== null
    && modelRegistry.modelStatus.get(modelRegistry.toGitUri(uri, STAGED_REF)) === 'ready')
}

it('retries the disk read from the same tab after switching views, keeping the staged side', async () => {
  readFile.mockRejectedValueOnce(new Error('temporary'))
  const tab = mount('note.md')
  await settle(tab)
  expect(watch).not.toHaveBeenCalled()
  for (const mode of ['preview', 'diff']) {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'diff.' + mode)
    if (!button) throw new Error('missing diff toggle: ' + mode)
    flushSync(() => button.click())
    expect(tab.viewMode).toBe(mode)
  }
  expect(readFile).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('session.readFileFailed')
  expect(retry()).not.toBeNull()
  flushSync(() => retry()?.click())
  await until('same pane renders disk content', () => editor() === 'current disk')
  expect(watch).toHaveBeenCalledExactlyOnceWith('p', { kind: 'file', workspaceId: 'w', path: tab.path }, expect.any(String))
  expect(readFile).toHaveBeenCalledTimes(2)
  expect(readFile.mock.calls[1]).toEqual(readFile.mock.calls[0])
  expect(getFileAtIndex).toHaveBeenCalledTimes(1)
  expect(retry()).toBeNull()
})

it('keeps a second failure recoverable without starting an automatic retry loop', async () => {
  readFile.mockRejectedValueOnce(new Error('one')).mockRejectedValueOnce(new Error('two'))
  await settle(mount('retry.md'))
  expect(retry()).not.toBeNull()
  flushSync(() => retry()?.click())
  await until('second failure', () => {
    const reading = diskDiffReading.peek('p', 'w', 'retry.md')
    return reading.state === 'error' && reading.error.message === 'two' && !!retry()
  })
  flushSync(() => retry()?.click())
  await until('manual retry succeeded', () => editor() === 'current disk')
  expect(readFile).toHaveBeenCalledTimes(3)
  expect(getFileAtIndex).toHaveBeenCalledTimes(1)
})

it('ignores a stale read failure after changing files', async () => {
  let reject!: (error: Error) => void
  readFile.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  mount('old.md')
  await until('old request started', () => !!reject)
  show('new.md')
  await until('new file ready', () => editor() === 'current disk')
  reject(new Error('old failure'))
  await expect(readFile.mock.results[0]?.value).rejects.toThrow('old failure')
  expect(editor()).toBe('current disk')
  expect(retry()).toBeNull()
  expect(readFile).toHaveBeenCalledTimes(2)
})

it('still opens an empty buffer for a missing file', async () => {
  readFile.mockRejectedValueOnce(new Error('ENOENT'))
  mount('missing.md')
  await until('empty buffer opened', () => editor() === '')
  expect(retry()).toBeNull()
  expect(readFile).toHaveBeenCalledTimes(1)
})

it('does not seed or show an empty buffer while the replica is still unknown', async () => {
  let finish!: () => void
  readFile.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ success: true, data: { content: 'settled', truncated: false, totalSize: 7 } })
  }))
  const tab = mount('pending.md')
  await until('disk request waiting', () => !!finish)
  expect(editor()).toBeUndefined()
  expect(modelRegistry.getModelByUri(buildModelUri('workspace:w', tab.path)) == null).toBe(true)
  expect(retry()).toBeNull()
  finish()
  await until('resolved disk buffer', () => editor() === 'settled')
  expect(readFile).toHaveBeenCalledTimes(1)
})

it('hides retry during an in-flight retry and shares the staged side', async () => {
  let finish!: () => void
  readFile.mockRejectedValueOnce(new Error('transient')).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ success: true, data: { content: 'retried', truncated: false, totalSize: 7 } })
  }))
  await settle(mount('joined.md'))
  flushSync(() => retry()?.click())
  await until('retry waiting without another button', () => !!finish && !retry())
  expect(readFile).toHaveBeenCalledTimes(2)
  expect(getFileAtIndex).toHaveBeenCalledTimes(1)
  finish()
  await until('retry published', () => editor() === 'retried')
  expect(readFile).toHaveBeenCalledTimes(2)
})

it.each([
  { kind: 'too-large', truncated: true, binary: false },
  { kind: 'binary', truncated: false, binary: true },
] as const)('preserves the $kind disk-model status and read limit', async ({ kind, truncated, binary }) => {
  const file = { success: true, data: { content: '', totalSize: EDITOR_CONFIRM_FILE_BYTES + 1, truncated, binary } }
  readFile.mockResolvedValueOnce(file)
  const tab = mount(kind + '.md')
  const diskUri = modelRegistry.toDiskUri(buildModelUri('workspace:w', tab.path))
  await until('disk status from read', () => modelRegistry.modelStatus.get(diskUri) === kind)
  expect(readFile).toHaveBeenCalledExactlyOnceWith('p', 'w', tab.path, EDITOR_CONFIRM_FILE_BYTES)
  expect(modelRegistry.getModelByUri(diskUri)).toBeUndefined()
  expect(retry()).toBeNull()
  if (truncated) expect(modelRegistry.modelTotalSizes.get(diskUri)).toBe(file.data.totalSize)
})
