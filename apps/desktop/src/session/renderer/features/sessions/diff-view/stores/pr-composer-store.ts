import type { GitBranchRef } from '@gugu/session-core/git';
import { makeAutoObservable, observable, runInAction } from 'mobx';
import { replica } from '@/lib/replica';
import { rpc } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import type { PullRequestDraft, PullRequestDraftError } from '@shared/core/pull-requests/pull-request-draft';

type DraftTarget = { projectId: string; workspaceId: string; sessionId: string; base: GitBranchRef };

/**
 * Whether the session has a way to draft without tools. Its provider and model are part of the entry, so a switch asks
 * again.
 */
export const pullRequestDraftable = replica({
  name: 'pullRequestDraftable',
  scope: 'account',
  // The session's own machine answers, whatever the link to the backend says.
  networkMode: 'always',
  read: (_owner, projectId: string, sessionId: string, _providerId: string, _model: string, _connectionId: string) =>
    rpc.pullRequests.canDraftPullRequest(projectId, sessionId),
});

/**
 * What the pull request composer holds for one branch. It outlives the composer: a folded section, another tab or
 * another branch keeps the typed text, and a draft that is still being written lands here.
 */
export class PrComposerStore {
  /** Opened by a button: it stays until it is closed. */
  open = false;
  /** Closed by the person: it no longer shows by itself. */
  closed = false;
  /** A button opened it and it has not taken focus yet. */
  focusWanted = false;
  /** null = nothing typed or drafted: the field shows the branch name read as words. */
  title: string | null = null;
  body = '';
  /** The person typed in a field. */
  edited = false;
  baseOverride: GitBranchRef | null = null;
  targetRemoteName: string | null = null;
  asDraft = false;
  /** The draft being written. */
  requestId: string | null = null;
  drafted: Pick<PullRequestDraft, 'drafter' | 'cut'> | null = null;
  draftError: PullRequestDraftError | null = null;
  /** The person stopped a draft: "Create" no longer drafts by itself. */
  draftStopped = false;
  /** Asked from outside the composer (commit and create PR): it drafts as soon as it can. */
  draftRequested = false;
  creating = false;
  createError: string | null = null;
  /** The pull request just created, until the synced one takes the composer's place. */
  created: { url: string; number: number } | null = null;

  constructor() {
    // `shows` is read while rendering, so it is not an action: an action's reads are not followed.
    makeAutoObservable(this, { baseOverride: observable.ref, shows: false });
  }

  /** Empty again, once what it held has become a pull request. */
  private reset(): void {
    this.requestId = null;
    this.open = false;
    this.closed = false;
    this.focusWanted = false;
    this.title = null;
    this.body = '';
    this.edited = false;
    this.baseOverride = null;
    this.targetRemoteName = null;
    this.asDraft = false;
    this.drafted = null;
    this.draftError = null;
    this.draftStopped = false;
    this.draftRequested = false;
    this.creating = false;
    this.createError = null;
    this.created = null;
  }

  openComposer(): void {
    this.open = true;
    this.closed = false;
    this.focusWanted = true;
    this.created = null;
  }

  focused(): void {
    this.focusWanted = false;
  }

  /** The typed text stays for the next time it is opened. */
  close(projectId: string): void {
    this.cancelDraft(projectId);
    this.open = false;
    this.closed = true;
    this.draftRequested = false;
    this.focusWanted = false;
  }

  /**
   * Opened by a button it stays. By itself it shows while there is no pull request and the branch has commits of its
   * own, or a target picked by hand is being looked at.
   */
  shows({ hasPr, ownCommits }: { hasPr: boolean; ownCommits: number }): boolean {
    if (this.open) return true;
    const picked = this.baseOverride !== null || this.targetRemoteName !== null;
    return !hasPr && !this.closed && (ownCommits > 0 || picked || this.created !== null);
  }

  requestDraft(): void {
    this.openComposer();
    this.draftRequested = !this.edited;
  }

  setTitle(title: string): void {
    this.title = title;
    this.edited = true;
  }

  setBody(body: string): void {
    this.body = body;
    this.edited = true;
  }

  setBase(branch: GitBranchRef): void {
    this.baseOverride = branch;
  }

  setTargetRemote(name: string): void {
    this.targetRemoteName = name;
    this.baseOverride = null;
  }

  setAsDraft(asDraft: boolean): void {
    this.asDraft = asDraft;
  }

  startCreating(): void {
    this.creating = true;
    this.createError = null;
  }

  /** `null`: the request itself failed, and is reported where it was made. */
  finishCreating(outcome: { error: string } | { created: { url: string; number: number } } | null): void {
    this.creating = false;
    if (!outcome) return;
    if ('error' in outcome) this.createError = outcome.error;
    else {
      this.reset();
      this.created = outcome.created;
    }
  }

  /** The written draft, or why there is none; null when it was stopped meanwhile. */
  async draft({ projectId, workspaceId, sessionId, base }: DraftTarget): Promise<PullRequestDraft | PullRequestDraftError | null> {
    const requestId = crypto.randomUUID();
    this.requestId = requestId;
    this.draftRequested = false;
    this.draftError = null;
    this.drafted = null;
    let answer: PullRequestDraft | PullRequestDraftError;
    try {
      const result = await rpc.pullRequests.draftPullRequest(projectId, workspaceId, {
        sessionId,
        base: { kind: 'branch', branch: base },
        requestId,
      });
      answer = result.success ? result.data : result.error;
    } catch (error) {
      log.warn('pr draft: the request failed', error);
      answer = { type: 'harness_failed' };
    }
    if (this.requestId !== requestId) return null;
    runInAction(() => {
      this.requestId = null;
      if ('title' in answer) {
        this.title = answer.title;
        this.body = answer.body;
        this.edited = false;
        this.drafted = { drafter: answer.drafter, cut: answer.cut };
      } else if (answer.type !== 'cancelled') {
        this.draftError = answer;
      }
    });
    return answer;
  }

  /** The person stopped the draft: "Create" no longer drafts by itself. */
  stopDraft(projectId: string): void {
    if (this.requestId) this.draftStopped = true;
    this.cancelDraft(projectId);
  }

  private cancelDraft(projectId: string): void {
    const requestId = this.requestId;
    if (!requestId) return;
    this.requestId = null;
    void rpc.pullRequests.cancelPullRequestDraft(projectId, requestId);
  }
}
