import { describe, expect, it } from 'vitest'
import { sentFileSource, settleSentFileSource } from './sentFileSource'

describe('sentFileSource', () => {
  it('a click while sending gets the item its send commits', async () => {
    const source = sentFileSource('m1')
    settleSentFileSource('m1', { id: 'm1', file_item_id: 'item-1' })
    await expect(source).resolves.toEqual({ kind: 'item', itemId: 'item-1' })
  })

  it('a whisper commits no folder item: its file is read by its message', async () => {
    const source = sentFileSource('w1')
    settleSentFileSource('w1', { id: 'w1', file_item_id: null })
    await expect(source).resolves.toEqual({ kind: 'message', messageId: 'w1' })
  })

  it('a click after the commit but before the row on screen changed still gets the item', async () => {
    settleSentFileSource('m2', { id: 'm2', file_item_id: 'item-2' })
    await expect(sentFileSource('m2')).resolves.toEqual({ kind: 'item', itemId: 'item-2' })
  })

  it('a failed send opens nothing, and does not answer the click after it is sent again', async () => {
    const first = sentFileSource('m3')
    settleSentFileSource('m3', null)
    await expect(first).rejects.toThrow('The file was not sent')
    const again = sentFileSource('m3')
    settleSentFileSource('m3', { id: 'm3', file_item_id: 'item-3' })
    await expect(again).resolves.toEqual({ kind: 'item', itemId: 'item-3' })
  })
})
