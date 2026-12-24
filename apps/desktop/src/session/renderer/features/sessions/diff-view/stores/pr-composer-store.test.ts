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
