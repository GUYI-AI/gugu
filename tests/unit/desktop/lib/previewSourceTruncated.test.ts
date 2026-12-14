// @vitest-environment node
// Contract v3 §5: a list preview's source is its first 1024 characters, marked `preview_source_truncated` when cut. A
// reference running into the cut may be cut itself: only references wholly inside it are expanded.
import { expect, it, vi } from 'vitest'

const { CHAT, FIRST, SECOND } = vi.hoisted(() => ({
  CHAT: '11111111-1111-4111-8111-111111111111', FIRST: '22222222-2222-4222-8222-222222222222', SECOND: '33333333-3333-4333-8333-333333333333',
}))
vi.mock('../../../../apps/desktop/src/lib/widgetLabels', () => ({
  widgetReferenceTexts: async () => new Map([[`message:${CHAT}/${FIRST}`, 'First label'], [`message:${CHAT}/${SECOND}`, 'Second label']]),
}))
const { messagePreviewLines } = await import('../../../../apps/desktop/src/lib/messagePreviews')

const source = `gugu-chat://${CHAT}/${FIRST}\n\nbetween\n\ngugu-chat://${CHAT}/${SECOND}`

it('a cut source expands only the references wholly inside it; an uncut one expands all', async () => {
  const [cut, whole] = await messagePreviewLines([
    { preview: 'plain', source, truncated: true },
    { preview: 'plain', source },
  ])
  expect(cut).toContain('First label')
  expect(cut).not.toContain('Second label')
  expect(cut).toContain('between')
  expect(whole).toContain('First label')
  expect(whole).toContain('Second label')
})
