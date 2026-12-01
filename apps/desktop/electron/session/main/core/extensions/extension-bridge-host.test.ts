import { afterEach, describe, expect, it, vi } from 'vitest';
import { extensionPresentation, requireHost, setExtensionBridgeHost, type ExtensionBridgeHost } from './extension-bridge-host';

const presentation = { locale: 'en-US', themeMode: 'dark' as const, fullscreen: false, windowFocused: true };
const host = (): ExtensionBridgeHost => ({ deliver: vi.fn(), presentation: () => presentation, selfGuguNumber: () => null });

afterEach(() => setExtensionBridgeHost(null));

describe('extension bridge host', () => {
  it('refuses to answer before a host is installed', () => {
    expect(() => extensionPresentation()).toThrow('App bridge host is not installed');
    expect(() => requireHost()).toThrow('App bridge host is not installed');
  });

  it('answers with the installed host until it is removed again', () => {
    const installed = host();
    setExtensionBridgeHost(installed);
    expect(requireHost()).toBe(installed);
    expect(extensionPresentation()).toEqual(presentation);
    setExtensionBridgeHost(null);
    expect(() => extensionPresentation()).toThrow('App bridge host is not installed');
  });
});
