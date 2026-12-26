// @vitest-environment jsdom
import { err, ok } from '@gugu/session-shared'
import { act, createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../../../../../../../../tests/support/testHarness'
import { CommitCard } from './commit-card'

const page = vi.hoisted(() => ({
  git: { branchName: 'feature', unstagedFileChanges: [], stageAllFiles: vi.fn(), unstageAllFiles: vi.fn(), commit: vi.fn(), push: vi.fn() },
  changesView: {
    hold: vi.fn(), release: vi.fn(), suppressNextAutoExpand: vi.fn(), setExpanded: vi.fn(), showPrComposer: vi.fn(),
    requestDraft: vi.fn(), prComposerFor: () => ({ requestDraft: page.changesView.requestDraft, shows: () => false }),
  },
  setGitIdentity: vi.fn(),
  notify: vi.fn(),
}))

vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }))
vi.mock('@/lib/notices', () => ({ notify: page.notify }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { gitRepository: { localIdentity: async () => ({ name: 'Ada', email: 'ada@example.com' }) } } }))
vi.mock('@renderer/features/sessions/workspace-backend/workspace-backend', () => ({
  workspaceBackend: () => ({ machine: { kind: 'remote', label: () => 'box' }, setGitIdentity: page.setGitIdentity }),
}))
vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useSessionViewContext: () => ({ projectId: 'p' }),
  useWorkspaceId: () => 'w',
  useWorkspaceSurface: () => ({ diffView: { changesView: page.changesView, effectiveCommitAction: 'commit', setCommitAction: vi.fn() }, prStore: null }),
  useWorkspace: () => ({ gitWorktree: page.git, gitRepository: null }),
}))
vi.mock('../hooks/use-openable-pull-request', () => ({ useOpenablePullRequest: () => ({ repositoryUrl: 'r', branch: 'feature' }) }))
vi.mock('@renderer/lib/ui/split-button', () => ({
  SplitButton: ({ actions }: { actions: { value: string; action: () => void }[] }) =>
    actions.map(({ value, action }) => createElement('button', { key: value, 'data-action': value, onClick: action })),
}))

afterEach(() => { vi.clearAllMocks() })

/** A machine whose git does not know whom to sign as asks for it, whichever button committed, then finishes that one. */
describe('commit on a machine with no git identity', () => {
  it.each(['commit', 'commit-push', 'commit-pr'])('%s asks for the identity and carries on with it', async (action) => {
    page.git.stageAllFiles.mockResolvedValue(ok())
    page.git.commit.mockResolvedValueOnce(err({ type: 'identity_unknown', message: 'Author identity unknown' })).mockResolvedValue(ok())
    page.git.push.mockResolvedValue(ok())
    page.setGitIdentity.mockResolvedValue({ ok: true })
    const harness = createReactHarness()
    await harness.render(createElement(CommitCard, { autoStage: true }))
    const click = (selector: string) => act(async () => { harness.container.querySelector<HTMLButtonElement>(selector)!.click() })

    await click(`[data-action="${action}"]`)
    const form = harness.container.querySelector('[data-testid="git-identity"]')
    expect(form).not.toBeNull()
    expect(page.notify).not.toHaveBeenCalled()
    expect(page.git.unstageAllFiles).toHaveBeenCalledOnce()
    expect(page.changesView.release).toHaveBeenCalled()

    await act(async () => { [...form!.querySelectorAll('button')].at(-1)!.click() })
    expect(page.setGitIdentity).toHaveBeenCalledWith('w', { name: 'Ada', email: 'ada@example.com' })
    expect(page.git.commit).toHaveBeenCalledTimes(2)
    // Pushing waits a second on 「committed」 first.
    await act(() => vi.waitFor(() => expect(page.git.push).toHaveBeenCalledTimes(action === 'commit-push' ? 1 : 0), { timeout: 3000 }))
    expect(page.changesView.requestDraft).toHaveBeenCalledTimes(action === 'commit-pr' ? 1 : 0)
    harness.cleanup()
  })
})
