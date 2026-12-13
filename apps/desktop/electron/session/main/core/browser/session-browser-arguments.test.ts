import { describe, expect, it } from 'vitest';
import { sessionBrowserArguments } from './server-session-browser';

describe('standalone launch arguments', () => {
  it('keeps the old displayless process and credential flags when called without an option', () => {
    expect(sessionBrowserArguments('/profile', 'UA', false)).toEqual([
      '--headless=new', '--remote-debugging-pipe', '--user-data-dir=/profile', '--user-agent=UA',
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
      '--password-store=basic', '--use-mock-keychain', 'about:blank',
    ]);
  });

  it('keeps standalone on the private pipe without desktop-specific credential changes outside macOS', () => {
    const args = sessionBrowserArguments('/desktop profile', 'UA', false, {
      platform: 'win32', automationControlled: false, credentialStore: 'mock-keychain',
    });
    expect(args).toContain('--remote-debugging-pipe');
    expect(args).toContain('--user-data-dir=/desktop profile');
    expect(args).toContain('--disable-blink-features=AutomationControlled');
    expect(args).not.toContain('--use-mock-keychain');
    expect(args.some(arg => arg.startsWith('--remote-debugging-port'))).toBe(false);
  });
});
