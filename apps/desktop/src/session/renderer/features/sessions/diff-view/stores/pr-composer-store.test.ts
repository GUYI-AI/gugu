import { describe, expect, it, vi } from 'vitest';
import { PrComposerStore } from './pr-composer-store';

vi.mock('@renderer/lib/ipc', () => ({ rpc: { pullRequests: {} } }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@/lib/replica', () => ({ replica: (definition: unknown) => definition }));

const created = { created: { url: 'https://github.com/o/r/pull/1', number: 1 } };

describe('PrComposerStore creating', () => {
  it('shows the pull request of the branch in the composer', () => {
    const store = new PrComposerStore();
    store.follow('a');
    store.startCreating()(created);
    expect(store.created).toEqual(created.created);
    expect(store.creating).toBe(false);
  });

  it('keeps another branch’s fields when the first branch’s create lands late', () => {
    const store = new PrComposerStore();
    store.follow('a');
    const finish = store.startCreating();
    store.follow('b');
    expect(store.creating).toBe(false);
    store.setTitle('typed for b');
    finish(created);
    expect(store.title).toBe('typed for b');
    expect(store.created).toBeNull();
  });
});

describe('PrComposerStore showing', () => {
  const branchWithWork = { hasPr: false, ownCommits: 1 };

  it('shows by itself only for a branch with commits of its own and no pull request', () => {
    const store = new PrComposerStore();
    expect(store.showsOn('a', branchWithWork)).toBe(true);
    expect(store.showsOn('a', { hasPr: false, ownCommits: 0 })).toBe(false);
    expect(store.showsOn('a', { hasPr: true, ownCommits: 1 })).toBe(false);
  });

  it('stays closed once closed, keeping the typed text, until opened again', () => {
    const store = new PrComposerStore();
    store.openComposer('a');
    store.setTitle('typed');
    expect(store.showsOn('a', { hasPr: true, ownCommits: 0 })).toBe(true);
    store.close('project');
    expect(store.showsOn('a', branchWithWork)).toBe(false);
    store.openComposer('a');
    expect(store.showsOn('a', { hasPr: true, ownCommits: 0 })).toBe(true);
    expect(store.title).toBe('typed');
  });

  it('does not leave when another base is picked that already has the commits', () => {
    const store = new PrComposerStore();
    store.follow('a');
    store.setBase({ type: 'remote', branch: 'release', remote: { name: 'origin', url: '' } });
    expect(store.showsOn('a', { hasPr: false, ownCommits: 0 })).toBe(true);
  });
});
