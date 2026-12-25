/** @jsxImportSource solid-js */
import { textFilePatch } from '@gugu/session-core/lib';

import { describe, expect, it, vi } from 'vitest'
import { createChatContext } from '../chat-context'
import { createChatState } from '../state/chat-state'
import { createChatView } from '../chat-view'
import type { TranscriptTurn } from '../model'
import { until } from '../../../../tests/support/awaitCondition'
import { fileChangeSummaryUnitDef } from '../components/rows/file-change-summary/file-change-summary.def'
import type { FileChangeSummaryItem } from '../model'
import { makeContractCtx, renderAndMeasureUnit } from './contract'
import { mountRecordedFileDiff, type RecordedDiffAnnotationSlot } from '../components/rows/tools/diff/recorded-file-diff'
const item: FileChangeSummaryItem = {
  kind: 'file-change-summary',
  id: 't:file-changes',
  turnId: 't',
  adds: 5, dels: 0,
  files: Array.from({ length: 5 }, (_, i) => ({
    path: `/workspace/subfolder/${i}/test.txt`,
    adds: 1,
    dels: 0,
    diffs: [
      {
        kind: 'diff',
        id: `d${i}`,
        patches: [textFilePatch(`/workspace/subfolder/${i}/test.txt`, null, 'hello')],

        status: 'done'
      }
    ]
  }))
}
// owner 10-17: Codex 的这张卡只列文件与增删数,改动去右侧看;卡里 ❌ 铺逐行改动(截图里的 `+edited` `+two`)。
const single: FileChangeSummaryItem = { ...item, id: 't1:file-changes', files: item.files.slice(0, 1) }

describe('an Edited row has the output card\'s Open with', () => {
  it.each([240, 800])('its menu button stays inside the row at %ipx, and opens the menu for that file, not the row', async (width) => {
    const onOpenFile = vi.fn()
    const onOutputMenu = vi.fn()
    const onOpenFileChange = vi.fn()
    const reading = await renderAndMeasureUnit(
      fileChangeSummaryUnitDef,
      single,
      makeContractCtx({ width }),
      (host) => {
        const row = host.querySelector<HTMLElement>('.gg-file-row[title*="/"]')!
        const mode = row.querySelector<HTMLElement>('[data-slot="file-card-open-with"]')!
        const inside = mode.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5 ? 1 : 0
        mode.click()
        return { inside, menu: onOutputMenu.mock.calls.length, opened: onOpenFile.mock.calls.length + onOpenFileChange.mock.calls.length }
      },
      { onOpenFile, onOpenFileChange, onOutputMenu, outputOpenMode: () => ({ label: 'Open with', menu: true }) }
    )
    expect(reading.dom).toBe(reading.computed)
    expect(reading.inspected).toEqual({ inside: 1, menu: 1, opened: 0 })
    expect(onOutputMenu.mock.calls[0]![0].output).toEqual({ kind: 'file', path: single.files[0].path })
  })

  // A menu of one is not a choice: where the host's menu would hold only Copy path, the button is that action, done on click.
  it.each([240, 800])('a one-action host draws that action itself at %ipx: its own icon, named, no menu popup', async (width) => {
    const onOpenFile = vi.fn()
    const onOutputMenu = vi.fn()
    const onOpenFileChange = vi.fn()
    const reading = await renderAndMeasureUnit(
      fileChangeSummaryUnitDef,
      single,
      makeContractCtx({ width }),
      (host) => {
        const row = host.querySelector<HTMLElement>('.gg-file-row[title*="/"]')!
        const mode = row.querySelector<HTMLElement>('[data-slot="file-card-open-with"]')!
        const inside = mode.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5 ? 1 : 0
        const shape = { copyPath: mode.title === 'Copy path' ? 1 : 0, named: mode.getAttribute('aria-label') === `Copy path: ${row.title.split('/').pop()}` ? 1 : 0,
          popup: mode.hasAttribute('aria-haspopup') ? 1 : 0, icons: mode.querySelectorAll('svg').length }
        mode.click()
        return { inside, ...shape, menu: onOutputMenu.mock.calls.length, opened: onOpenFile.mock.calls.length + onOpenFileChange.mock.calls.length }
      },
      { onOpenFile, onOpenFileChange, onOutputMenu, outputOpenMode: () => ({ label: 'Copy path', menu: false }) }
    )
    expect(reading.dom).toBe(reading.computed)
    expect(reading.inspected).toEqual({ inside: 1, copyPath: 1, named: 1, popup: 0, icons: 1, menu: 1, opened: 0 })
  })

  it('opens just the selected file’s recorded patches on hosts that support a diff view', async () => {
    const onOpenFile = vi.fn()
    const onOpenFileChange = vi.fn()
    const file = single.files[0]!
    const actual = file.diffs[0]!.patches[0]!
    const other = textFilePatch('/workspace/unrelated.txt', 'before', 'after')
    const later = textFilePatch(file.path, 'hello', 'hello again')
    const files = [{ ...file, diffs: [
      { ...file.diffs[0]!, patches: [actual, other] },
      { ...file.diffs[0]!, id: 'later', patches: [later] },
    ] }]
    await renderAndMeasureUnit(fileChangeSummaryUnitDef, { ...single, files }, makeContractCtx({ width: 800 }),
      (host) => {
        host.querySelector<HTMLButtonElement>('.gg-file-row[title*="/"] > button')!.click()
        return {}
      },
      { onOpenFile, onOpenFileChange }
    )
    expect(onOpenFileChange).toHaveBeenCalledExactlyOnceWith({
      turnId: single.turnId, path: file.path, patches: [actual, later]
    })
    expect(onOpenFile).not.toHaveBeenCalled()
  })
})

it('renders all recorded hunks for the selected file and reports missing patch text', () => {
  const context = createChatContext({ locale: () => 'en-US' })
  const host = document.createElement('div')
  const path = '/workspace/target.txt'
  const target = textFilePatch('target.txt', 'old text', Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join('\n'))
  const other = textFilePatch('other.txt', null, 'other file')
  const multiFile = {
    ...target,
    changes: [{ operation: 'modify', path }, ...other.changes],
    patch: { format: 'git_patch', text: other.patch!.text + target.patch!.text },
  }
  const later = textFilePatch(path, 'previous context', 'later edit')
  const slots: RecordedDiffAnnotationSlot[] = []
  const recorded = mountRecordedFileDiff(host, context, {
    turnId: 't', path, patches: [multiFile, later, { ...later, patch: null }],
  }, slot => slots.push(slot))
  try {
    expect(recorded).toMatchObject({ available: true, partial: true })
    expect(host.querySelectorAll('[data-patch-row="add"]')).toHaveLength(16)
    expect(host.querySelectorAll('[data-patch-row="remove"]')).toHaveLength(2)
    expect(host.querySelector('[data-patch-section="0"] [data-patch-row="remove"]')?.getAttribute('data-old-line')).toBe('1')
    expect(host.querySelector('[data-patch-section="1"] [data-patch-row="add"]')?.getAttribute('data-new-line')).toBe('1')
    expect(host.textContent).toContain('line 15')
    expect(host.textContent).toContain('later edit')
    expect(host.textContent).not.toContain('other file')
    expect(slots).toHaveLength(18)
    const deleted = slots.find(slot => slot.patchIndex === 0 && slot.oldLine === 1)!
    const added = slots.find(slot => slot.patchIndex === 1 && slot.newLine === 1)!
    expect(deleted).toMatchObject({ text: 'old text', oldLine: 1, newLine: undefined })
    expect(added).toMatchObject({ text: 'later edit', oldLine: undefined, newLine: 1 })
    expect(added.editor.previousElementSibling).toBe(added.control.closest('[data-patch-row]'))
  } finally {
    recorded.dispose()
    context.dispose()
  }
})

// Each file's own icon: a sheet and a script, ❌ the same grey document twice.
describe('an Edited row draws its file by its icon', () => {
  it('a sheet and a script each get their own icon and colour', async () => {
    const files = ['/w/预算.xlsx', '/w/run.py'].map((path, i) => ({ ...item.files[i]!, path }))
    const reading = await renderAndMeasureUnit(fileChangeSummaryUnitDef, { ...item, files }, makeContractCtx({ width: 420, isCollapsed: () => true }), (host) => {
      const icons = [...host.querySelectorAll('.gg-file-row[title*="/"] svg[data-file-icon]')].map((icon) => icon.getAttribute('data-file-icon'))
      return { files: icons.length, sheet: icons[0] === 'sheet' ? 1 : 0, code: icons[1] === 'py' ? 1 : 0 }
    })
    expect(reading.dom).toBe(reading.computed)
    expect(reading.inspected).toEqual({ files: 2, sheet: 1, code: 1 })
  })
})

describe('file change result card geometry', () => {
  it.each([240, 420, 800])(
    'keeps all cells inside %ipx, collapsed and with the file list open; never an inline diff',
    async (width) => {
      for (const mode of ['closed', 'files']) {
        const ctx = makeContractCtx({ width, isCollapsed: (id) => mode === 'files' && id === item.id })
        const reading = await renderAndMeasureUnit(
          fileChangeSummaryUnitDef,
          item,
          ctx,
          (host) => ({
            summaries: host.querySelectorAll('[data-slot="file-change-summary"]').length,
            paths: host.querySelectorAll('.gg-file-row[title*="/"]').length,
            panels: host.querySelectorAll('[role="region"]').length,
            diffText: host.textContent?.includes('+hello') ? 1 : 0
          }),
          { onOpenFile: () => {} }
        )
        expect(reading.dom).toBe(reading.computed)
        expect(reading.spill).toBeLessThanOrEqual(1)
        expect(reading.inspected.summaries).toBe(1)
        expect(reading.inspected.paths).toBe(mode === 'closed' ? 0 : 5)
        expect(reading.inspected.panels, 'the card drew an inline diff panel').toBe(0)
        expect(reading.inspected.diffText, 'the card drew changed lines').toBe(0)
      }
    }
  )

  it.each([240, 800])('a single file shows its one row directly at %ipx: no disclosure, no inline diff', async (width) => {
    const reading = await renderAndMeasureUnit(
      fileChangeSummaryUnitDef,
      single,
      makeContractCtx({ width }),
      (host) => ({
        paths: host.querySelectorAll('.gg-file-row[title*="/"]').length,
        toggles: host.querySelectorAll('[data-collapse-id]').length,
        panels: host.querySelectorAll('[role="region"]').length,
        diffText: host.textContent?.includes('+hello') ? 1 : 0,
        // The whole card is the one button — icon, name, 「已编辑，+1 −0，…/一层」; the whole path as its tooltip.
        rowTitle: host.querySelector<HTMLElement>('.gg-file-row[title*="/"]')?.title === '/workspace/subfolder/0/test.txt' ? 1 : 0,
        rowName: host.querySelector('.gg-file-row[title*="/"]')?.textContent?.includes('test.txt') ? 1 : 0,
        rowFolder: host.querySelector('.gg-file-row[title*="/"]')?.textContent?.replace(/\s/g, '').includes('…/0') ? 1 : 0,
        rowTile: host.querySelector('.gg-file-row[title*="/"] svg') ? 1 : 0,
        counts: (host.textContent?.match(/\+1/g) ?? []).length
      }),
      { onOpenFile: () => {} }
    )
    expect(reading.dom).toBe(reading.computed)
    expect(reading.spill).toBeLessThanOrEqual(1)
    expect(reading.inspected.paths).toBe(1)
    const { rowTitle, rowName, rowFolder, rowTile, counts } = reading.inspected
    expect({ rowTitle, rowName, rowFolder, rowTile, counts }, 'the row is the whole button: the whole path as its tooltip, the last folder on it, the counts once').toEqual({ rowTitle: 1, rowName: 1, rowFolder: 1, rowTile: 1, counts: 1 })
    expect(reading.inspected.toggles, 'a one-file card has nothing to expand').toBe(0)
    expect(reading.inspected.panels).toBe(0)
    expect(reading.inspected.diffText).toBe(0)
  })
})

it('settles once below the reply, lists the files without their changed lines, and opens the exact path beside', async () => {
  const context = createChatContext({ locale: () => 'en-US' })
  const state = createChatState(context)
  const host = document.createElement('div')
  host.style.cssText = 'width:720px;height:520px;'
  document.body.append(host)
  const onOpenFile = vi.fn()
  const view = createChatView({ context, state, parent: host, commands: { onOpenFile } })
  const turn = {
    id: 't',
    seq: 1,
    initiator: 'user',
    items: [
      { kind: 'message', id: 'u', seq: 0, role: 'user', text: 'Edit two files' },
      ...item.files.slice(0, 2).flatMap((f) => f.diffs),
      { kind: 'message', id: 'a', seq: 3, role: 'assistant', text: 'Files updated.' }
    ]
  } as TranscriptTurn
  const summary = () => host.querySelector<HTMLElement>('[data-slot="file-change-summary"]')
  try {
    state.transcript.activeTurn.set(turn)
    await until('active reply mounts', () => host.textContent?.includes('Files updated.') === true)
    expect(summary()).toBeNull()
    state.transcript.history.seed([{ ...turn, outcome: { kind: 'done' } }])
    await until('result card mounts after settlement', () => !!summary())
    expect(host.querySelectorAll('[data-slot="file-change-summary"]')).toHaveLength(1)
    summary()!.querySelector<HTMLButtonElement>('[data-collapse-id="t:file-changes"]')!.click()
    await until('the file list opens', () => summary()!.querySelectorAll('.gg-file-row[title*="/"]').length === 2)
    expect(summary()!.textContent, 'the card spread the changed lines inline').not.toContain('+hello')
    expect(summary()!.querySelectorAll('[role="region"]')).toHaveLength(0)
    // Every control the card offers (every button but a file path, which opens beside), pressed in turn: none may
    // spread the changed lines inline. The old card hid them one press deeper, behind 「查看变更」 — reading only the
    // opened list never saw them.
    const pressed = new Set<string>()
    for (let round = 0; round < 8; round++) {
      const control = [...summary()!.querySelectorAll<HTMLButtonElement>(':scope > .gg-file-row > button, [data-slot="file-card-open-with"]')]
        .find((button) => !pressed.has(button.textContent ?? ''))
      if (!control) break
      const label = control.textContent ?? ''
      pressed.add(label)
      control.click()
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      expect(summary()!.textContent, `pressing "${label}" spread the changed lines inline`).not.toContain('+hello')
      expect(summary()!.querySelectorAll('[role="region"]')).toHaveLength(0)
    }
    expect(pressed.size, 'no control was pressed: the sweep proved nothing').toBeGreaterThan(0)
    if (summary()!.querySelectorAll('.gg-file-row[title*="/"]').length === 0) {
      summary()!.querySelector<HTMLButtonElement>('[data-collapse-id="t:file-changes"]')!.click()
      await until('the file list reopens', () => summary()!.querySelectorAll('.gg-file-row[title*="/"]').length === 2)
    }
    summary()!.querySelector<HTMLButtonElement>('.gg-file-row[title*="/"] > button')!.click()
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith({
      path: item.files[0].path,
      itemId: 'd0',
      source: 'diff'
    })
  } finally {
    view.dispose()
    host.remove()
  }
})
