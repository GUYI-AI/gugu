import { describe, expect, it } from 'vitest'
import { sendingFileItem, settleSendingFileItem } from './sendingFileItem'

describe('sendingFileItem', () => {
  it('a click while sending gets the item its send commits', async () => {
    const item = sendingFileItem('m1')
    settleSendingFileItem('m1', { file_item_id: 'item-1' })
    await expect(item).resolves.toBe('item-1')
  })

  it('a click after the commit but before the row on screen changed still gets the item', async () => {
    settleSendingFileItem('m2', { file_item_id: 'item-2' })
    await expect(sendingFileItem('m2')).resolves.toBe('item-2')
  })

  it('a failed send opens nothing, and does not answer the click after it is sent again', async () => {
    const first = sendingFileItem('m3')
    settleSendingFileItem('m3', null)
    await expect(first).rejects.toThrow('The file was not sent')
    const again = sendingFileItem('m3')
    settleSendingFileItem('m3', { file_item_id: 'item-3' })
    await expect(again).resolves.toBe('item-3')
  })
})
