import { describe, expect, it, vi } from 'vitest'
import { chatFileActions } from '../../../../apps/desktop/electron/chatFileActions'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'
import type { FileContext, FileMetadata } from '@gugu/core/shared/fileResolver'
import type { ChatFile, Keeping } from '../../../../apps/desktop/shared/keeping'

const sha = '0'.repeat(64)
const source = { actor: { accountId: 'viewer', actorId: 'viewer' }, ref: { item_id: 'item' } }
const path = '/Downloads/clip.mp4'
function host() {
  const local = vi.fn(async (_context: FileContext, _sha: string): Promise<string | null> => null)
  const metadata = vi.fn(async (_context: FileContext): Promise<FileMetadata> => ({ status: 'ready',
    revision: { source: 'managed-object', file_name: 'clip.mp4', content_type: 'video/mp4', size_bytes: 42, sha256: sha } }))
  const open = vi.fn(async () => {})
  const copy = vi.fn(), reveal = vi.fn(), download = vi.fn(async () => true)
  const leave = {} as Keeping
  const keep = vi.fn(async (_scope: number, _file: ChatFile, run: (leave: Keeping) => Promise<{ saved: boolean }>) => run(leave))
  const withFile = vi.fn(async (_leave: Keeping, _context: FileContext, _name: string, _sha: string, run: (file: string) => Promise<void>) => run(path))
  const programs = vi.fn(async () => [{ id: 'player', label: 'Player', icon: 'data:image/png;base64,YQ==' }])
  const menu = chatFileActions({ labels: () => hostCatalog('en-US').fileActions,
    local, metadata, open, copy, reveal, download, keep, withFile, programs })
  return { local, metadata, open, copy, reveal, download, keep, leave, withFile, programs, menu }
}

describe('chat file menu', () => {
  it('saves and opens in an app only through the window, not a reveal, a copy or a menu', async () => {
    const h = host()
    await h.menu(source)
    await h.menu(source, { action: 'download', sha }, 5)
    const file = { ref: source.ref, name: 'clip.mp4', actor: source.actor }
    expect(h.keep.mock.calls.map(([scope, given]) => [scope, given])).toEqual([[5, file]])
    await h.menu(source, { action: 'open', handler: 'player', sha }, 5)
    h.local.mockResolvedValue(path)
    await h.menu(source, { action: 'reveal', sha }, 5)
    await h.menu(source, { action: 'copy', sha }, 5)
    expect(h.keep).toHaveBeenCalledTimes(2)
  })
  it('saves and opens nothing when the window refuses', async () => {
    const h = host()
    h.keep.mockResolvedValue({ saved: false })
    await h.menu(source, { action: 'download', sha }, 5)
    await h.menu(source, { action: 'open', handler: 'player', sha }, 5)
    expect(h.download).not.toHaveBeenCalled()
    expect(h.withFile).not.toHaveBeenCalled()
    expect(h.open).not.toHaveBeenCalled()
  })
  it('does not enumerate installed applications to offer download or reveal', async () => {
    const h = host()
    expect((await h.menu(source, 'menu')).map(i => i.label)).toEqual(['Download'])
    h.local.mockResolvedValue(path)
    expect((await h.menu(source, 'menu')).map(i => i.label)).toEqual([expect.stringMatching(/^Show in /), 'Copy Local Path', 'Save As…'])
    expect(h.programs).not.toHaveBeenCalled()
    expect(h.download).not.toHaveBeenCalled()
    expect(h.withFile).not.toHaveBeenCalled()
  })
  it('reads metadata only on opening, then hands the saved copy to the system', async () => {
    const h = host()
    const items = await h.menu(source)
    expect(items.map(i => i.label)).toEqual(['Download', 'Open With'])
    expect(h.programs).toHaveBeenCalledWith(null, 'clip.mp4')
    expect(h.withFile).not.toHaveBeenCalled()
    expect(h.download).not.toHaveBeenCalled()
    await h.menu(source, { sha, action: 'download' }, 56)
    expect(h.download).toHaveBeenCalledWith(h.leave, source, 'clip.mp4', sha, 56)
    expect(h.reveal).not.toHaveBeenCalled()
    expect(h.open).not.toHaveBeenCalled()
    const apps = items[1]!
    if (!('choices' in apps)) throw new Error('No program choices')
    expect(apps.choices[0]!.icon).toBe('data:image/png;base64,YQ==')
    await h.menu(source, apps.choices[0]!.pick, 56)
    expect(h.open).toHaveBeenCalledWith(path, 'player')
    expect(h.metadata).toHaveBeenCalledTimes(3)
  })
  it('changes Download to Reveal only after a save and never silently downloads to reveal a missing file', async () => {
    const h = host()
    const download = { action: 'download', sha } as const
    await h.menu(source, download, 5)
    expect((await h.menu(source))[0]).toMatchObject({ pick: download })
    h.local.mockResolvedValue(path)
    expect((await h.menu(source))[0]).toMatchObject({ pick: { action: 'reveal' } })
    await expect(h.menu(source, download, 5)).rejects.toThrow(/changed/)
    await h.menu(source, { action: 'reveal', sha })
    expect(h.reveal).toHaveBeenCalledWith(path)
    await h.menu(source, { action: 'open', handler: 'player', sha }, 5)
    expect(h.open).toHaveBeenCalledWith(path, 'player')
    expect(h.withFile).not.toHaveBeenCalled()
    await h.menu(source, { action: 'saveAs', sha }, 5)
    expect(h.download).toHaveBeenCalledTimes(2)
    h.local.mockResolvedValue(null)
    await expect(h.menu(source, { action: 'reveal', sha })).rejects.toThrow(/changed/)
    expect(h.reveal).toHaveBeenCalledTimes(1)
    expect(h.download).toHaveBeenCalledTimes(2)
  })
  it('copies only an existing local path and never downloads on copy', async () => {
    const h = host()
    h.local.mockResolvedValue(path)
    h.programs.mockResolvedValue([])
    expect((await h.menu(source)).map(i => i.label)).toEqual([expect.stringMatching(/^Show in /), 'Copy Local Path', 'Save As…'])
    await h.menu(source, { sha, action: 'copy' })
    expect(h.copy).toHaveBeenCalledWith(path)
    h.local.mockResolvedValue(null)
    await expect(h.menu(source, { sha, action: 'copy' })).rejects.toThrow(/changed/)
    expect(h.withFile).not.toHaveBeenCalled()
  })
  it('reports failures from the system before the action completes', async () => {
    const h = host()
    h.local.mockResolvedValue(path)
    h.copy.mockRejectedValueOnce(new Error('Clipboard unavailable'))
    h.reveal.mockRejectedValueOnce(new Error('Finder unavailable'))
    await expect(h.menu(source, { sha, action: 'copy' })).rejects.toThrow('Clipboard unavailable')
    await expect(h.menu(source, { sha, action: 'reveal' })).rejects.toThrow('Finder unavailable')
  })
  it('refuses revoked and stale picks without calling a local application', async () => {
    const h = host()
    await expect(h.menu(source, { sha: '1'.repeat(64), action: 'reveal' })).rejects.toThrow(/changed/)
    h.metadata.mockResolvedValue({ status: 'denied', sha256: null })
    expect(await h.menu(source)).toEqual([])
    await expect(h.menu(source, { sha, action: 'open', handler: 'player' }, 5)).rejects.toThrow(/unavailable/)
    expect(h.withFile).not.toHaveBeenCalled()
    expect(h.local).not.toHaveBeenCalled()
    expect(h.programs).not.toHaveBeenCalled()
  })
})

it('keeps window commands and merges programs into the named submenu only', async () => {
  const { addFolderFileActions } = await import('../../../../apps/desktop/electron/session/main/core/apps/folder-file-actions')
  const another = { id: 'app:else', label: 'Elsewhere', items: [{ id: 'app:0', label: 'Item' }] }
  const beside = { id: 'app:beside', label: 'Open beside' }
  const open = { id: 'app:open-in', label: 'Open with', items: [beside] }
  const reveal = { id: 'file:reveal0', label: 'Show in Finder' }
  const player = { id: 'file:open0', label: 'Player' }
  const programs = { id: 'file:programs', label: 'Programs', items: [player] }
  const download = { id: 'app:download', label: 'Download' }
  const saveAs = { id: 'file:saveAs3', label: 'Save As…' }
  expect(addFolderFileActions([another, open, download], [])).toEqual([another, open, download])
  // A chat file: the host saves it, so the App's Download goes.
  expect(addFolderFileActions([another, open, download], [reveal, programs, saveAs])).toEqual([
    another, reveal, { ...open, items: [beside, { type: 'separator' }, player] }, saveAs,
  ])
  // A working copy's file: the host shows and opens it; the App's Download stays.
  expect(addFolderFileActions([another, open, download], [reveal, programs])).toEqual([
    another, reveal, { ...open, items: [beside, { type: 'separator' }, player] }, download,
  ])
  expect(addFolderFileActions([another], [reveal, programs])).toEqual([another])
})

it("offers a working copy's file the system's programs for it, run on its path", async () => {
  const { localFileActions } = await import('../../../../apps/desktop/electron/chatFileActions')
  const open = vi.fn(async () => {}), reveal = vi.fn(async () => {})
  const programs = vi.fn(async () => [{ id: 'player', label: 'Player', icon: 'data:image/png;base64,YQ==' }])
  const rows = await localFileActions({ labels: () => hostCatalog('en-US').fileActions, programs, reveal, open })('/work/clip.mp4')
  expect(programs).toHaveBeenCalledWith('/work/clip.mp4', 'clip.mp4')
  expect(rows.map(row => row.label)).toEqual([expect.stringMatching(/^Show in /), 'Open With'])
  const apps = rows[1]!
  if (!('choices' in apps)) throw new Error('No program choices')
  expect(apps.choices[0]).toMatchObject({ label: 'Player', icon: 'data:image/png;base64,YQ==' })
  await apps.choices[0]!.run()
  expect(open).toHaveBeenCalledWith('/work/clip.mp4', 'player')
  const first = rows[0]!
  if ('choices' in first) throw new Error('Reveal is a row')
  await first.run()
  expect(reveal).toHaveBeenCalledWith('/work/clip.mp4')
})

it("runs the program picked for a working copy's file, not the row beside it", async () => {
  const { setFolderFileActions, folderFileActions } = await import('../../../../apps/desktop/electron/session/main/core/apps/folder-file-actions')
  const reveal = vi.fn(async (_path: string) => {}), open = vi.fn(async (_path: string) => {})
  setFolderFileActions(vi.fn(), async (path) => [{ label: 'Show', run: () => reveal(path) }, { label: 'Open With', choices: [{ label: 'Player', run: () => open(path) }] }], async () => {})
  const rows = await folderFileActions({ local: '/work/clip.mp4' }, 1)
  const ids = rows.flatMap(row => row.type === 'separator' ? [] : [row.id, ...(row.items ?? []).flatMap(item => item.type === 'separator' ? [] : [item.id])])
  expect(new Set(ids).size).toBe(ids.length)
  const { findContentMenuItem } = await import('../../../../apps/desktop/src/session/shared/content-context-menu')
  const programs = rows[1]!
  if (programs.type === 'separator' || !programs.items) throw new Error('No programs submenu')
  const player = programs.items[0]!
  if (player.type === 'separator') throw new Error('No program row')
  await findContentMenuItem(rows, player.id)?.click?.()
  expect(open).toHaveBeenCalledWith('/work/clip.mp4')
  expect(reveal).not.toHaveBeenCalled()
})
