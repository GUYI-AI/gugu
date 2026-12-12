import { vimNavigationHint } from './vim-navigation-hint';
import { promptEditorShortcuts } from '@gugu/session-ui/react/components';
import type { Hotkey } from '@tanstack/react-hotkeys';
import React, { useState } from 'react';
import { getEffectiveHotkey, useShortcutOverrides, type CommandId } from '@renderer/lib/hooks/useKeyboardShortcuts';
import { COMMANDS } from '@shared/commands';
import { commandLabel } from '@renderer/lib/commands/command-copy';
import { type BaseModalProps } from '@renderer/lib/modal/modal-provider';
import { Shortcut } from '@renderer/lib/ui/shortcut';
import type { SessionMessageKey } from '@renderer/localization/messages';
import { useSessionMessages } from '@renderer/localization/use-session-messages';

/** One line: what it does, and the commands (their keys as set now) or the fixed keys that do it. */
type Row = [SessionMessageKey, ...(CommandId | { key: Hotkey })[]];
type Group = [SessionMessageKey, Row[]];

const fixed = (key: string) => ({ key: key as Hotkey });
const LEFT: Group[] = [
  ['keyboard.help.noMouse', [
    ['keyboard.help.regions'],
    ['keyboard.help.composer', 'session.focusComposer'],
    ['keyboard.help.row', fixed('J'), fixed('K')],
    ['keyboard.help.fiveRows', fixed('Shift+J'), fixed('Shift+K')],
    ['keyboard.help.anyRows', fixed('8'), fixed('J')],
    ['keyboard.help.openRow', fixed('Enter')],
  ]],
  ['keyboard.help.messageBox', [
    ...promptEditorShortcuts('submit', true).map(({ action, keys }): Row => [`keyboard.${action}`, ...keys.map(fixed)]),
    ['keyboard.help.toMessages', 'session.leaveComposer'],
  ]],
  ['keyboard.categoryCreate', [
    ['keyboard.help.agent', 'app.newSession'], ['keyboard.help.groupChat', 'app.newGroupChat'],
    ['keyboard.help.tab', 'session.openAddMenu'], ['keyboard.help.terminal', 'session.newTerminal'],
  ]],
  ['keyboard.help.agent', [
    ['keyboard.help.rename', 'session.rename'], ['keyboard.help.pin', 'session.pinHighlighted'],
    ['keyboard.help.archive', 'session.archiveHighlighted'], ['keyboard.help.model', 'session.switchModel'],
  ]],
];
const RIGHT: Group[] = [
  ['keyboard.help.goTo', [
    ['keyboard.help.anything', 'app.quickSwitcher'], ['keyboard.help.allCommands', 'app.commandPalette'],
    ['keyboard.help.findHere', 'app.find'], ['keyboard.help.searchAll', 'app.globalSearch'],
    ['keyboard.help.nextChat', 'session.previous', 'session.next'],
    ['keyboard.help.unreadChat', 'chat.previousUnread', 'chat.nextUnread'],
    ['keyboard.help.numberedChat', 'chat.select1', 'chat.select9'],
    ['keyboard.help.history', 'app.navigateBack', 'app.navigateForward'],
    ['keyboard.help.latest', 'chat.scrollToBottom'],
  ]],
  ['keyboard.help.tabs', [
    ['keyboard.help.close', 'session.tabClose'], ['keyboard.help.reopen', 'session.tabReopen'],
    ['keyboard.help.nextTab', 'session.tabNext', 'session.tabPrev'],
    ['keyboard.help.split', 'session.splitPane'], ['keyboard.help.fullView', 'session.fullscreenTab'],
    ['keyboard.help.address', 'session.browserFocusUrl'],
  ]],
  ['keyboard.help.window', [
    ['keyboard.help.sidebar', 'app.toggleLeftSidebar'], ['keyboard.help.settings', 'app.settings'],
    ['keyboard.help.thisPage', 'app.showKeyboardShortcuts'],
  ]],
];
/** On the page already, under another line: the chats between the first and the ninth, a window's ⌘W, a dialog's own button. */
const LISTED = new Set<CommandId>([
  ...[...LEFT, ...RIGHT].flatMap(([, rows]) => rows.flatMap(([, ...keys]) => keys.filter((key) => typeof key === 'string'))),
  ...([2, 3, 4, 5, 6, 7, 8] as const).map((n) => `chat.select${n}` as const),
  'app.closeWindow', 'app.confirm', 'app.focusNextPane', 'app.focusPreviousPane',
]);

export const KeyboardShortcutsCheatSheet: React.FC<BaseModalProps> = ({ onClose }) => {
  const keyboard = useShortcutOverrides();
  const [query, setQuery] = useState('');
  const { translate } = useSessionMessages();
  const needle = query.trim().toLowerCase();

  const section = (title: string, rows: { label: string; keys: (Hotkey | null)[]; inline?: boolean }[]) => {
    // A command with no key has no line: the palette finds it.
    const shown = rows.map(({ label, keys, inline }) => ({ label, inline, keys: keys.filter((key) => key !== null) }))
      .filter(({ label, inline, keys }) => (inline || keys.length > 0) && label.toLowerCase().includes(needle));
    return shown.length === 0 ? null : (
      <section key={title}>
        <h3 className="mb-1.5 px-2 text-[length:var(--font-caption)] font-medium text-foreground-muted">{title}</h3>
        {shown.map(({ label, keys }) => (
          <div key={label} data-shortcut-row="" className="flex min-h-7 items-center justify-between gap-3 rounded-md px-2 py-0.5">
            <span className="text-[length:var(--font-body)] text-foreground">{label}</span>
            <span className="flex shrink-0 gap-2">{keys.map((key) => <Shortcut key={key} hotkey={key} variant="keycaps" />)}</span>
          </div>
        ))}
      </section>
    );
  };
  const column = (groups: Group[]) => groups.map(([title, rows]) => section(translate(title), rows.map(([label, ...keys]) => ({
    label: label === 'keyboard.help.regions' && keyboard ? vimNavigationHint(keyboard, translate).directions : translate(label),
    inline: label === 'keyboard.help.regions',
    keys: keys.map((key) => (typeof key === 'string' ? getEffectiveHotkey(key, keyboard) : key.key)),
  }))));
  const own = (Object.keys(COMMANDS) as CommandId[]).filter((id) => !LISTED.has(id))
    .map((id) => ({ label: commandLabel(id), keys: [getEffectiveHotkey(id, keyboard)] }));

  return (
    <div className="flex max-h-[80vh] flex-col">
      <div className="flex items-center gap-3 border-b border-foreground/10 px-4 py-3">
        <h2 className="shrink-0 text-sm font-semibold">{translate('keyboard.cheatSheetTitle')}</h2>
        <input
          type="text"
          placeholder={translate('keyboard.cheatSheetSearch')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full flex-1 rounded-md border border-foreground/10 bg-[var(--em-surface-input)] px-3 py-1.5 text-sm text-foreground placeholder:text-foreground-muted/60 focus:outline-none focus:border-border-1"
        />
        <button
          type="button"
          onClick={() => onClose()}
          className="shrink-0 rounded-sm p-1 text-foreground-muted transition-colors hover:text-foreground"
          aria-label={translate('common.close')}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M1 1L13 13M1 13L13 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="grid min-h-0 flex-1 items-start gap-6 overflow-y-auto p-4 sm:grid-cols-2">
        <div className="flex flex-col gap-5">{column(keyboard?.vimNavigation ? LEFT : LEFT.slice(1))}</div>
        <div className="flex flex-col gap-5">{column(RIGHT)}{section(translate('keyboard.help.own'), own)}</div>
      </div>
      <div className="border-t border-foreground/10 px-4 py-2 text-tiny text-foreground-muted">{translate('keyboard.customizeHint')}</div>
    </div>
  );
};
