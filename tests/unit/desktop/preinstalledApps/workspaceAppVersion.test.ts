// @vitest-environment jsdom
// A named version (a `?v=` link, a message's attachment) on the real app.js (owner 12-02): it reads as that version, read
// only, its number in the tab's title; its pencil is struck through and, pressed, asks to go to the latest version, which
// opens as the plain file (no version) in its own tab. Dismissed, nothing changes.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import * as language from '@codemirror/language'
import * as cmState from '@codemirror/state'
import * as cmView from '@codemirror/view'
import { EditorView } from '@codemirror/view'
import * as lezerHighlight from '@lezer/highlight'
import { basicSetup } from 'codemirror'
import * as autocomplete from '@codemirror/autocomplete'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { until } from '../../../support/awaitCondition'
import { fakeSharedMenu } from './sharedMenu'

const TEXT = '# Plan\n\nversion three'
const entry = {
  id: 'plan', chat: 'chat-1', name: 'plan.md', displayName: 'plan', contentType: 'text/markdown', type: 'text', size: TEXT.length,
  version: 3, createdAt: null, updatedAt: null, createdBy: null, sourceMessageIds: [],
}
const menu = fakeSharedMenu({ more: 'More' })
const gugu = {
  showContextMenu: menu.showContextMenu,
  navigation: { go: vi.fn(async () => true) },
  setTabTitle: vi.fn(async (_title: string) => {}),
  getContext: vi.fn(async () => ({ chat: { id: 'chat-1', name: 'G', kind: 'group', groupId: 'chat-1' }, file: { chat: 'chat-1', id: 'plan', version: 3 }, locale: 'en', navigation: { canBack: true, canForward: false, backToConversation: true }, capabilities: ['files:read', 'files:write'] })),
  onContextChanged: vi.fn(() => () => {}),
  onLink: vi.fn(() => () => {}),
  reportError: vi.fn(async () => {}),
  codemirror: vi.fn(async () => ({ EditorView, EditorState: cmState.EditorState, basicSetup, markdown, markdownLanguage, view: cmView, state: cmState, language, autocomplete, lezerHighlight })),
  markdown: vi.fn(async () => ({ render: (element: Element, text: string) => { element.innerHTML = `<div class="gg-md"><p data-line="1-3">${text}</p></div>` } })),
  files: {
    viewPreferences: vi.fn(async () => ({ showAppData: false })), list: vi.fn(async () => [entry]),
    onChanged: vi.fn(() => () => {}),
    // That version's stored bytes: what the host hands a named version (app-files-core @@@snapshot-open).
    open: vi.fn(async () => ({ entry, type: 'text', readOnlyReason: 'stored-bytes', text: TEXT, exact: true, close: () => {} })),
    canDelete: vi.fn(async () => [true]),
    openWith: vi.fn(async (_file: unknown, _options?: unknown) => {}),
  },
}

const $ = (id: string) => document.getElementById(id) as HTMLElement

beforeAll(async () => {
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  const html = readFileSync(resolve(process.cwd(), 'apps/desktop/preinstalled-apps/workspace/index.html'), 'utf8')
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
  Object.assign(globalThis, { gugu })
  Object.assign(window, { gugu })
  // @ts-expect-error — 内置 App 是不经构建的纯 ES module,没有类型;运行时 import 可用。
  await import('../../../../apps/desktop/preinstalled-apps/workspace/app.js')
  await until('the version is shown', () => document.querySelector('.cm-editor') !== null && $('preview').textContent?.includes('version three') === true)
})

describe('a named version of a file', () => {
  test('reads as that version: read only, its number in the tab title, the pencil struck through', async () => {
    await until('the tab is titled', () => gugu.setTabTitle.mock.calls.some(([title]) => title === 'plan.md · version 3'))
    expect(document.body.dataset.mode).toBe('preview')
    expect($('mode-edit').hidden).toBe(false)
    expect($('mode-edit').classList.contains('struck')).toBe(true)
    expect($('mode-edit').title).toBe('Version 3 is read-only: edit the latest')
    expect($('doc-status').textContent).toBe('Read-only')
    expect(EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!.state.readOnly).toBe(true)
  })

  test('its pencil asks first; dismissed, nothing changes', async () => {
    $('mode-edit').click()
    await until('the question is asked', () => menu.isOpen())
    expect(menu.labels()).toEqual(['This is version 3 (read-only). Go to the latest version to edit it?', 'Go to the latest version'])
    await menu.dismiss()
    expect(gugu.files.openWith).not.toHaveBeenCalled()
    expect(document.body.dataset.mode).toBe('preview')
  })

  test('confirmed, the file as it is now opens: no version named, this tab left as it is', async () => {
    $('mode-edit').click()
    await until('the question is asked', () => menu.isOpen())
    await menu.pick('Go to the latest version')
    expect(gugu.files.openWith).toHaveBeenCalledTimes(1)
    const [opened, options] = gugu.files.openWith.mock.calls[0]!
    expect((opened as { id: string }).id).toBe('plan')
    expect(options).toBeUndefined()
    expect(document.body.dataset.mode).toBe('preview')
    expect($('preview').textContent).toContain('version three')
  })
})
