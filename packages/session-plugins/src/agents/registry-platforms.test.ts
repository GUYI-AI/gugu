import { afterEach, expect, it, vi } from 'vitest';

// Some descriptors are built from process.platform when their module loads (antigravity has no terminal leg on
// Windows), and CI runs on one platform. Load the registry fresh as each shipped platform: building it validates
// every descriptor, so a platform-only mismatch fails here instead of when the packaged app starts.
// @parcel/watcher picks its native binary by platform as it loads; descriptors do not use it.
vi.mock('@parcel/watcher', () => ({ default: {} }));

const realPlatform = process.platform;
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform });
  vi.resetModules();
});

it.each(['win32', 'darwin', 'linux'] as const)('every agent plugin descriptor is valid on %s', async (platform) => {
  vi.resetModules();
  Object.defineProperty(process, 'platform', { value: platform });
  const { pluginRegistry } = await import('./registry');
  expect(pluginRegistry.get('antigravity')).toBeDefined();
});
