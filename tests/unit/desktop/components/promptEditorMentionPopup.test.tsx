// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PromptEditor } from '../../../../packages/session-ui/src/react/components/prompt-editor/prompt-editor'
import type { MentionItem, RenderMentionIcon } from '../../../../packages/session-ui/src/react/components/prompt-editor/types'
import { appendToComposer, readComposer } from '../../../support/composerEditor'
import { createReactHarness } from '../../../support/testHarness'

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness() })
afterEach(() => harness.cleanup())

async function openMentionPopup(items: MentionItem[], renderMentionIcon?: RenderMentionIcon, onMentionInsert?: (item: MentionItem) => void) {
  await harness.render(<PromptEditor inputTestId="mention-editor" queryMentions={async () => items} renderMentionIcon={renderMentionIcon} onMentionInsert={onMentionInsert} />)
  const editor = harness.container.querySelector<HTMLElement>('[data-testid="mention-editor"]')!
  await act(async () => { editor.focus(); appendToComposer(editor, '@') })
  const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  await vi.waitFor(() => expect(options()).toHaveLength(items.length))
  return { editor, rows: options() }
}

it('keeps disabled suggestions visible and does not select them', async () => {
  const renderIcon = vi.fn(() => null)
  const onMentionInsert = vi.fn()
  const { editor, rows: [locked] } = await openMentionPopup([
    { id: 'locked', kind: 'custom', label: 'Metadata unavailable', name: 'Unavailable task', disabled: true },
  ], renderIcon, onMentionInsert)

  expect(locked.getAttribute('aria-disabled')).toBe('true')
  expect(locked.textContent).toBe('Unavailable task')
  expect(renderIcon).not.toHaveBeenCalled()
  await act(async () => { locked.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
  expect(onMentionInsert).not.toHaveBeenCalled()
  expect(readComposer(editor)).toBe('@')
})

it('stacks task and file details when the popup has both types of suggestions', async () => {
  const renderIcon = vi.fn<RenderMentionIcon>(item => item.id === 'agent' ? <span data-agent-icon="" /> : null)
  const { rows: [agent, file] } = await openMentionPopup([
    { id: 'agent', kind: 'custom', label: 'Night shift', role: 'agent', name: 'Agent One', description: '  Runtime checks  ' },
    { id: 'file', kind: 'file', label: '/project/docs/report.pdf', name: 'report.pdf' },
  ], renderIcon)

  expect(agent.textContent).toContain('Runtime checks')
  expect(agent.textContent).toContain('Agent One: agent')
  expect(agent.querySelector('[data-agent-icon]')).not.toBeNull()
  expect(file.textContent).toContain('report.pdf')
  expect(file.textContent).toContain('project/docs/')
  expect(file.querySelector('svg')?.getAttribute('data-file-icon')).toBe('pdf')
})
