import { afterEach, describe, expect, it, vi } from 'vitest';
import { requireHost, setAppBridgeHost, type AppBridgeHost } from '../app-pages/bridge-host';

const presentation = { locale: 'en-US', themeMode: 'dark' as const, fullscreen: false, windowFocused: true };
const host = (): AppBridgeHost => ({ deliver: vi.fn(), presentation: () => presentation, selfGuguNumber: () => null });

afterEach(() => setAppBridgeHost(null));

describe('extension bridge host', () => {
  it('refuses to answer before a host is installed', () => {
    expect(() => requireHost().presentation()).toThrow('App bridge host is not installed');
    expect(() => requireHost()).toThrow('App bridge host is not installed');
  });

  it('answers with the installed host until it is removed again', () => {
    const installed = host();
    setAppBridgeHost(installed);
    expect(requireHost()).toBe(installed);
    expect(requireHost().presentation()).toEqual(presentation);
    setAppBridgeHost(null);
    expect(() => requireHost().presentation()).toThrow('App bridge host is not installed');
  });
});
