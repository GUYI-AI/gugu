import { describe, expect, it, vi } from 'vitest';
import { PrComposerStore } from './pr-composer-store';

vi.mock('@renderer/lib/ipc', () => ({
  rpc: { pullRequests: { draftPullRequest: () => new Promise(() => {}), cancelPullRequestDraft: vi.fn() } },
}));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@/lib/replica', () => ({ replica: (definition: unknown) => definition }));

const created = { created: { url: 'https://github.com/o/r/pull/1', number: 1 } };
const base = { type: 'remote', branch: 'release', remote: { name: 'origin', url: '' } } as const;

describe('PrComposerStore creating', () => {
  it('shows the pull request just made in place of the fields it was made from', () => {
    const store = new PrComposerStore();
    store.setTitle('typed');
    store.startCreating();
    store.finishCreating(created);
    expect(store.created).toEqual(created.created);
    expect([store.creating, store.title]).toEqual([false, null]);
  });
});

describe('PrComposerStore showing', () => {
  const branchWithWork = { hasPr: false, ownCommits: 1 };

  it('shows by itself only for a branch with commits of its own and no pull request', () => {
    const store = new PrComposerStore();
    expect(store.shows(branchWithWork)).toBe(true);
    expect(store.shows({ hasPr: false, ownCommits: 0 })).toBe(false);
    expect(store.shows({ hasPr: true, ownCommits: 1 })).toBe(false);
  });

  it('stays closed once closed, keeping the typed text, until opened again', () => {
    const store = new PrComposerStore();
    store.openComposer();
    store.setTitle('typed');
    expect(store.shows({ hasPr: true, ownCommits: 0 })).toBe(true);
    store.close('project');
    expect(store.shows(branchWithWork)).toBe(false);
    store.openComposer();
    expect(store.shows({ hasPr: true, ownCommits: 0 })).toBe(true);
    expect(store.title).toBe('typed');
  });

  it('takes a stopped draft as a choice to write it oneself, and a close during one as no such choice', () => {
    const writing = () => {
      const store = new PrComposerStore();
      store.openComposer();
      void store.draft({ projectId: 'p', workspaceId: 'w', sessionId: 's', base });
      return store;
    };
    const stopped = writing();
    stopped.stopDraft('p');
    const closed = writing();
    closed.close('p');
    expect([stopped.requestId, stopped.draftStopped]).toEqual([null, true]);
    expect([closed.requestId, closed.draftStopped]).toEqual([null, false]);
  });

  it('does not leave when a picked base already has the commits, and still gives way to a pull request', () => {
    const store = new PrComposerStore();
    store.setBase(base);
    expect(store.shows({ hasPr: false, ownCommits: 0 })).toBe(true);
    expect(store.shows({ hasPr: true, ownCommits: 0 })).toBe(false);
  });
});
