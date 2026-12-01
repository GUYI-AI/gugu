// A task card opens its task the way the agent's row in the chat's inner column does: a plain click goes to it, ⌘/Ctrl-click
// puts it beside (as that row's). A task on another of my machines is found through the link path.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const opened = vi.hoisted(() => ({ withinChat: vi.fn(), link: vi.fn() }))
vi.mock('../../../../apps/desktop/src/session/renderer/features/sidebar/sidebar-session-item', () => ({ openSessionWithinChat: opened.withinChat }))
vi.mock('../../../../apps/desktop/src/lib/guguLinks', () => ({ followLink: opened.link }))

const { openTaskCardSession } = await import('../../../../apps/desktop/src/components/chat/openTaskCardSession')
const task = { projectId: 'project-1', sessionId: 'session-1' }

describe('openTaskCardSession', () => {
  beforeEach(() => { opened.withinChat.mockClear(); opened.link.mockClear() })

  it('opens a task on this computer through the inner-column row opener, not beside unless asked', () => {
    openTaskCardSession(task, true)
    expect(opened.withinChat).toHaveBeenLastCalledWith('project-1', 'session-1', false)
    openTaskCardSession(task, true, true)
    expect(opened.withinChat).toHaveBeenLastCalledWith('project-1', 'session-1', true)
    expect(opened.link).not.toHaveBeenCalled()
  })

  it('finds a task on another machine through the link path', () => {
    openTaskCardSession(task, false)
    expect(opened.link).toHaveBeenLastCalledWith({ kind: 'session', sessionId: 'session-1' })
    openTaskCardSession(task, false, true)
    expect(opened.link).toHaveBeenLastCalledWith({ kind: 'session', sessionId: 'session-1', beside: true })
    expect(opened.withinChat).not.toHaveBeenCalled()
  })
})
