import { expect, it } from 'vitest'
import { annotationFileItemId, annotationMessageSource } from '@renderer/features/sessions/annotations/session-annotations'

// What a comment is on is what the preview asks with: the server names the author of a commented message by default.
it('gives the chat message a comment is on, and nothing for a comment on a session turn', () => {
  const on = (source: unknown) => ({ kind: 'message', messageId: 'm1', authorId: 'a', authorName: 'A', source }) as never
  expect(annotationMessageSource(on({ kind: 'chat', chatId: 'c1', messageId: 'm1' }))).toEqual({ kind: 'chat', chatId: 'c1', messageId: 'm1' })
  expect(annotationMessageSource(on({ kind: 'session', sessionId: 's1', itemId: 'i1' }))).toBeUndefined()
  expect(annotationMessageSource({ kind: 'message', audience: { is_whisper: true, sender_user_id: 'a' }, source: { kind: 'chat', chatId: 'c1', messageId: 'm1' } } as never)).toBeUndefined()
  expect(annotationFileItemId(on({ kind: 'chat', chatId: 'c1', messageId: 'm1' }))).toBeUndefined()
})
