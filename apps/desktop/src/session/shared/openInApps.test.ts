import { describe, expect, it } from 'vitest';
import { openInMenuApps } from './openInApps';

const ids = (args: Parameters<typeof openInMenuApps>[0]) => openInMenuApps(args).map((app) => app.id);

describe('openInMenuApps', () => {
  const installed = { finder: true, xcode: true, antigravity: true, terminal: true, cursor: false };

  it('lists every program detected here, in the table order, with the factory default first', () => {
    expect(ids({ installed, terminalEnabled: false, defaultApp: 'finder' })).toEqual(['finder', 'xcode', 'antigravity']);
  });

  it('puts the program last used first and keeps the rest in order', () => {
    expect(ids({ installed, terminalEnabled: false, defaultApp: 'antigravity' })).toEqual(['antigravity', 'finder', 'xcode']);
  });

  it('a last-used program no longer detected is simply not there', () => {
    expect(ids({ installed, terminalEnabled: false, defaultApp: 'cursor' })).toEqual(['finder', 'xcode', 'antigravity']);
  });

  it('lists terminals only while the terminal switch is on', () => {
    expect(ids({ installed, terminalEnabled: true, defaultApp: 'finder' })).toEqual(['finder', 'xcode', 'terminal', 'antigravity']);
  });
});
