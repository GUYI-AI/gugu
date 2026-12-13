import { describe, expect, it, vi } from 'vitest';
import { withConfiguredNpmRegistry } from './registry-download';

describe('withConfiguredNpmRegistry', () => {
  it('uses the registry the user configured', async () => {
    for (const listing of ['registry = "https://npm.example.com/"\n', '; user config\n@corp:registry=https://npm.corp/\n']) {
      const run = vi.fn(async (registry?: string) => registry);
      await expect(withConfiguredNpmRegistry(listing, 'pkg@1', run)).resolves.toBeUndefined();
      expect(run).toHaveBeenCalledTimes(1);
    }
  });

  it('goes mirror first, then npmjs, when no registry is configured', async () => {
    const tried: Array<string | undefined> = [];
    const out = await withConfiguredNpmRegistry('; "user" config from ~/.npmrc\nfund = false\n', 'pkg@1', async (registry) => {
      tried.push(registry);
      if (tried.length === 1) throw new Error('mirror down');
      return registry;
    });
    expect(tried).toEqual(['https://registry.npmmirror.com', 'https://registry.npmjs.org']);
    expect(out).toBe('https://registry.npmjs.org');
  });
});
