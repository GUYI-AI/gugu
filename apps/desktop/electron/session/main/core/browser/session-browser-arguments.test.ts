import { describe, expect, it } from 'vitest';
import { sessionBrowserArguments } from './server-session-browser';

describe('server browser launch arguments', () => {
  it('starts headless over the private pipe, with the basic password store, painting every task window', () => {
    expect(sessionBrowserArguments('/profile', 'UA', false)).toEqual([
      '--headless=new', '--remote-debugging-pipe', '--user-data-dir=/profile', '--user-agent=UA',
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
      '--password-store=basic', '--use-mock-keychain', '--disable-backgrounding-occluded-windows', 'about:blank',
    ]);
  });
});
