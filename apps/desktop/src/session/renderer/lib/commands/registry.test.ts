import { describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from './registry';

const surface = () => ({ closest: () => null }) as unknown as HTMLElement;

describe('live command dispatch', () => {
  it('find follows the focused surface and retains that target while a palette is open', () => {
    const registry = new CommandRegistry();
    const chat = surface();
    const terminal = surface();
    const findChat = vi.fn();
    const findTerminal = vi.fn();
    const disposeChat = registry.register({ scopeId: 'session-sub', isActive: (target) => target === chat,
      getCommands: () => [{ id: 'app.find', execute: findChat }] });
    registry.register({ scopeId: 'session-sub', isActive: (target) => target === terminal,
      getCommands: () => [{ id: 'app.find', execute: findTerminal }] });
    expect(registry.dispatch('app.find')).toBe(false);
    registry.setContext(chat);
    expect(registry.dispatch('app.find')).toBe(true);
    registry.setContext({ closest: () => ({}) } as unknown as HTMLElement);
    registry.dispatch('app.find');
    expect(findChat).toHaveBeenCalledTimes(2);
    expect(findTerminal).not.toHaveBeenCalled();
    registry.setContext(terminal);
    disposeChat();
    registry.dispatch('app.find');
    expect(findTerminal).toHaveBeenCalledTimes(1);
    registry.setContext(chat);
    expect(registry.dispatch('app.find')).toBe(false);
  });

  it('uses the most specific enabled handler and passes the explicitly targeted task', () => {
    const registry = new CommandRegistry();
    const rename = vi.fn();
    registry.register({ scopeId: 'app', getCommands: () => [{ id: 'session.rename', execute: rename }] });
    const unavailable = vi.fn();
    const dispose = registry.register({ scopeId: 'session-sub', getCommands: () => [{ id: 'session.rename', enabled: false, execute: unavailable }] });
    const session = { projectId: 'project-2', sessionId: 'task-9' };
    registry.dispatch('session.rename', session);
    expect(rename).toHaveBeenCalledWith(session);
    expect(unavailable).not.toHaveBeenCalled();
    dispose();
    registry.dispatch('session.rename');
    expect(rename).toHaveBeenCalledTimes(2);
  });
  it('resolves the close target before executing and never tries the second owner', () => {
    const registry = new CommandRegistry();
    const close = vi.fn();
    const tab = vi.fn(() => false);
    let enabled = true;
    registry.register({ scopeId: 'app', getCommands: () => [{ id: 'app.closeWindow', execute: close }] });
    registry.register({ scopeId: 'session-sub', getCommands: () => [{ id: 'session.tabClose', enabled, execute: tab }] });
    const ids = ['session.tabClose', 'app.closeWindow'] as const;
    expect(registry.dispatch(ids)).toBe(true);
    expect(tab).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    enabled = false;
    expect(registry.dispatch(ids)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it('resolves a command with the origin document’s context and the global fallback', () => {
    const registry = new CommandRegistry();
    const main = {} as Document;
    const popup = {} as Document;
    const other = {} as Document;
    const mainControl = Object.assign(surface(), { ownerDocument: main });
    const popupControl = Object.assign(surface(), { ownerDocument: popup });
    const findMain = vi.fn();
    const findPopup = vi.fn();
    const findGlobally = vi.fn();
    registry.register({ scopeId: 'session-sub', isActive: target => target === mainControl,
      getCommands: () => [{ id: 'app.find', execute: findMain }] }, main);
    registry.register({ scopeId: 'session-sub', isActive: target => target === popupControl,
      getCommands: () => [{ id: 'app.find', execute: findPopup }] }, popup);
    registry.register({ scopeId: 'app', getCommands: () => [{ id: 'app.find', execute: findGlobally }] });
    registry.setContext(mainControl);
    registry.setContext(popupControl);
    registry.dispatch('app.find', undefined, main);
    registry.dispatch('app.find', undefined, popup);
    registry.dispatch('app.find', undefined, other);
    expect(findMain).toHaveBeenCalledOnce();
    expect(findPopup).toHaveBeenCalledOnce();
    expect(findGlobally).toHaveBeenCalledOnce();
  });

  it('while the task page is hidden, the shell surface answers a command the hidden page also answers', () => {
    // The phone shell's search sheet mounts after the task page's always-mounted app shortcuts; both answer app.globalSearch.
    const registry = new CommandRegistry();
    const pageSearch = vi.fn();
    const phoneSearch = vi.fn();
    registry.register({ scopeId: 'app', getCommands: () => [{ id: 'app.globalSearch', execute: pageSearch }] });
    registry.register({ scopeId: 'app', surface: 'shell', getCommands: () => [{ id: 'app.globalSearch', execute: phoneSearch }] });
    registry.setSessionPageVisible(false);
    expect(registry.dispatch('app.globalSearch')).toBe(true);
    expect(phoneSearch).toHaveBeenCalledTimes(1);
    expect(pageSearch).not.toHaveBeenCalled();
  });

});
