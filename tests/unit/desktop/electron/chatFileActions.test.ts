import { describe, expect, it, vi } from 'vitest'
import { chatFileActions } from '../../../../apps/desktop/electron/chatFileActions'
import { hostCatalog } from '../../../../apps/desktop/shared/host-localization'
import type { FileContext, FileMetadata } from '@gugu/core/shared/fileResolver'

const sha = '0'.repeat(64)
const source = { actor: { accountId: 'viewer', actorId: 'viewer' }, ref: { item_id: 'item' } }
const path = '/Downloads/clip.mp4'
function host() {
  const local = vi.fn(async (_sha: string): Promise<string | null> => null)
  const metadata = vi.fn(async (_context: FileContext): Promise<FileMetadata> => ({ status: 'ready',
    revision: { source: 'managed-object', file_name: 'clip.mp4', content_type: 'video/mp4', size_bytes: 42, sha256: sha } }))
  const open = vi.fn(async () => {})
  const copy = vi.fn(), reveal = vi.fn()
  const withFile = vi.fn(async (_context: FileContext, _name: string, _sha: string, run: (file: string) => Promise<void>) => run(path))
  const programs = vi.fn(async () => [{ id: 'player', label: 'Player' }])
  const menu = chatFileActions({ labels: () => hostCatalog('en-US').fileActions,
    local, metadata, open, copy, reveal, withFile, programs })
  return { local, metadata, open, copy, reveal, withFile, programs, menu }
}

describe('chat file menu', () => {
  it('reads metadata only on opening, then hands the saved copy to the system', async () => {
    const h = host()
    const items = await h.menu(source)
    expect(items.map(i => i.label)).toEqual([expect.stringMatching(/^Download and Show in /), 'Open With'])
    expect(h.programs).toHaveBeenCalledWith(null, 'clip.mp4')
    expect(h.withFile).not.toHaveBeenCalled()
    await h.menu(source, { sha, action: 'reveal' })
    expect(h.reveal).toHaveBeenCalledWith(path)
    expect(h.open).not.toHaveBeenCalled()
    const apps = items[1]!
    if (!('choices' in apps)) throw new Error('No program choices')
    await h.menu(source, apps.choices[0]!.pick)
    expect(h.open).toHaveBeenCalledWith(path, 'player')
    expect(h.metadata).toHaveBeenCalledTimes(3)
  })
  it('copies only an existing local path and never downloads on copy', async () => {
    const h = host()
    h.local.mockResolvedValue(path)
    h.programs.mockResolvedValue([])
    expect((await h.menu(source)).map(i => i.label)).toEqual([expect.stringMatching(/^Show in /), 'Copy Local Path'])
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
    await expect(h.menu(source, { sha, action: 'open', handler: 'player' })).rejects.toThrow(/unavailable/)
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
  expect(addFolderFileActions([another, open], [reveal, programs])).toEqual([
    another, reveal, { ...open, items: [beside, { type: 'separator' }, player] },
  ])
  expect(addFolderFileActions([another], [reveal, programs])).toEqual([another])
})
