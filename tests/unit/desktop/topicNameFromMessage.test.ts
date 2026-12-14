import { expect, it } from 'vitest'
import { topicNameFromMessage } from '../../../apps/desktop/src/components/chat/topicAnchorModels'

it('keeps automatic topic names within the first 40 UTF-16 units without splitting a character', () => {
  const prefix = 'a'.repeat(38)
  expect(topicNameFromMessage(prefix + '🚲\nnext')).toBe(prefix + '🚲')
  expect(topicNameFromMessage(prefix + '🚲!')).toBe(prefix + '🚲…')
  expect(topicNameFromMessage(prefix + 'a🚲')).toBe(prefix + 'a…')
  expect(topicNameFromMessage(prefix + 'a𠮷!')).toBe(prefix + 'a…')
})
