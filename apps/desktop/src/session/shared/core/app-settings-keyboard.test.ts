import { describe, expect, it } from 'vitest';
import { createAppSettingsSchemas } from './app-settings';

const keyboard = (stored: unknown) => createAppSettingsSchemas({ isValidProviderId: () => true } as never).APP_SETTINGS_SCHEMA_MAP.keyboard.parse(stored);

describe('keys the user set before commands were merged', () => {
  it('moves each to the command that took over, and drops what has no successor', () => {
    expect(keyboard({
      'session.viewTerminals': 'Alt+1', 'session.tabRename': 'Alt+2', 'task.pin': 'Alt+3', 'task.archive': 'Alt+4',
      'app.zenMode': 'Alt+5', 'session.projectHome': 'Alt+6', 'session.tab3': 'Alt+7', 'app.closeModal': 'Alt+8',
    })).toEqual({
      'session.newTerminal': 'Alt+1', 'session.rename': 'Alt+2', 'session.pinHighlighted': 'Alt+3',
      'session.archiveHighlighted': 'Alt+4', 'app.toggleLeftSidebar': 'Alt+5', 'app.newSession': 'Alt+6',
    });
  });

  it('keeps what the user already set or cleared on the successor; clearing the old one clears nothing', () => {
    expect(keyboard({ 'task.pin': 'Alt+3', 'session.pinHighlighted': 'Alt+9' })).toEqual({ 'session.pinHighlighted': 'Alt+9' });
    expect(keyboard({ 'task.pin': 'Alt+3', 'session.pinHighlighted': null })).toEqual({ 'session.pinHighlighted': null });
    expect(keyboard({ 'session.viewTerminals': null })).toEqual({});
  });

  it('persists the opt-in alongside overrides', () => {
    const enabled = { vimNavigation: true, 'session.focusComposer': 'Alt+I' };
    expect(keyboard(enabled)).toEqual(enabled);
    expect(keyboard({ vimNavigation: false })).toEqual({ vimNavigation: false });
  });

  it('leaves every other key as it is', () => {
    const own = { 'session.focusComposer': 'Alt+I', 'chat.markAllRead': 'Shift+Escape', 'session.tabNext': null };
    expect(keyboard(own)).toEqual(own);
    expect(keyboard(undefined)).toEqual({});
  });
});
