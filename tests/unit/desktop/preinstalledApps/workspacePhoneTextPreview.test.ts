// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EditorView } from '@codemirror/view'
import * as cmView from '@codemirror/view'
import * as cmState from '@codemirror/state'
import * as cmLanguage from '@codemirror/language'
import { basicSetup } from 'codemirror'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { importPageScript } from '../../../support/pageScript'
import { until } from '../../../support/awaitCondition'
import { destroyCodeMirror } from '../../../support/destroyCodeMirror'

const fileEntry = (name: string) => ({
  id: name, chat: 'chat-1', name, displayName: name, type: 'text', contentType: 'text/plain',
  size: 105, createdAt: null, updatedAt: null, createdBy: null, sourceMessageIds: [],
})
const context = (name: string, phoneChatFilePreview = false) => ({
  chat: { id: 'chat-1', name: 'G', kind: 'group', groupId: 'chat-1' }, file: { chat: 'chat-1', id: name },
  viewState: { phoneChatFilePreview }, navigation: { canBack: true, canForward: false },
  locale: 'zh-CN', capabilities: ['files:read'],
})
let changeContext: (ctx: ReturnType<typeof context>) => void
const gugu = {
  setTabTitle: vi.fn(async () => {}),
  getContext: vi.fn(async () => context('布局检查.txt', true)),
  onContextChanged: vi.fn((listener: typeof changeContext) => { changeContext = listener; return () => {} }),
  onLink: vi.fn(() => () => {}),
  navigation: { go: vi.fn(async (_delta: number) => true) },
  codemirror: vi.fn(async () => ({ EditorView, EditorState: cmState.EditorState, basicSetup, view: cmView, state: cmState, language: cmLanguage, code: { highlighting: [], findBox: [] } })),
  files: {
    viewPreferences: vi.fn(async () => ({ showAppData: false })),
    onChanged: vi.fn(() => () => {}),
    forward: vi.fn(async (_files: unknown) => {}),
    download: vi.fn(async (_file: unknown) => true),
    open: vi.fn(async ({ id }: { id: string }) => ({
      entry: fileEntry(id), type: 'text', readOnly: true, status: 'online',
      bind: (view: EditorView) => {
        view.dispatch({ changes: { from: 0, insert: '第一行\n第二行' } })
        return () => {}
      },
      close: () => {}, onStatus: () => () => {}, onChange: () => () => {},
      presence: { others: [], onChange: () => () => {} },
    })),
  },
}

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
let leavePage = () => {}
beforeAll(async () => {
  Range.prototype.getBoundingClientRect ??= () => new DOMRect()
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList
  const html = readFileSync(resolve('apps/desktop/preinstalled-apps/workspace/index.html'), 'utf8')
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML
  vi.stubGlobal('gugu', gugu)
  // @ts-expect-error — The preinstalled App runs as unbundled JS.
  leavePage = await importPageScript(() => import('../../../../apps/desktop/preinstalled-apps/workspace/app.js'))
})
afterAll(() => {
  leavePage()
  destroyCodeMirror(document)
  vi.unstubAllGlobals()
})

it('renders the handed phone text file with its metadata, navigation, and existing file actions', async () => {
  await until('handed TXT opened', () => element('doc-title').textContent === '布局检查.txt' && !!document.querySelector('.cm-line'))
  expect(document.body.classList.contains('phone-chat-text-preview')).toBe(true)
  expect(document.body.classList.contains('phone-chat-plain-text')).toBe(true)
  expect(document.querySelectorAll('.doc-head')).toHaveLength(1)
  expect(element('phone-text-meta').textContent).toBe('TXT，105 B')
  for (const id of ['page-back', 'phone-text-share', 'phone-text-download', 'more']) {
    expect(element(id).hidden).toBe(false)
    expect(element(id).getAttribute('aria-label')).toBeTruthy()
  }
  element('page-back').click()
  element('phone-text-share').click()
  element('phone-text-download').click()
  expect(gugu.navigation.go).toHaveBeenCalledWith(-1)
  expect(gugu.files.forward).toHaveBeenCalledWith([fileEntry('布局检查.txt')])
  expect(gugu.files.download).toHaveBeenCalledWith(fileEntry('布局检查.txt'))
  expect([...document.querySelectorAll('.cm-line')].map(row => row.textContent)).toEqual(['第一行', '第二行'])
})

it('gives phone code the same single header but keeps the editor gutter', async () => {
  changeContext(context('example.js', true))
  await until('code opened via the same App', () => element('doc-title').textContent === 'example.js' && !!document.querySelector('.cm-lineNumbers'))
  expect(document.body.classList.contains('phone-chat-text-preview')).toBe(true)
  expect(document.body.classList.contains('phone-chat-plain-text')).toBe(false)
  expect(document.querySelectorAll('.doc-head')).toHaveLength(1)
  expect(element('phone-text-meta').textContent).toBe('JS，105 B')
  expect(document.querySelector('.cm-lineNumbers')).not.toBeNull()
  changeContext(context('example.js'))
  await until('default code header restored', () => !document.body.classList.contains('phone-chat-text-preview'))
  expect(element('phone-text-meta').hidden).toBe(true)
  expect(document.querySelector('.cm-lineNumbers')).not.toBeNull()
})
