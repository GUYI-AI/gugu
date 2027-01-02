import { sessionActionDefault, type ShortcutPlatform } from './shortcuts';

export const COMMAND_CATEGORIES = ['Create', 'Navigation', 'Current Conversation', 'View', 'Tab Navigation', 'Git', 'Browser', 'Apps', 'Diagnostics'] as const;
export type CommandCategory = (typeof COMMAND_CATEGORIES)[number];

export type CommandAlias = string | { character: string; region: 'navigation' };

/** The single catalog for built-in command labels and key bindings. */
export interface CommandDef {
  id: string;
  /** English name. Shown words come from the session catalog: `labelKey` (a menu's own name) or `command.<id>`. */
  label: string;
  labelKey?: string;
  /** English help text; shown words come from `commandHelp.<id>`. */
  description: string;
  iconKey?: string;
  category: CommandCategory;
  defaultHotkey?: string | ((platform: ShortcutPlatform) => string | undefined);
  /** Aliases stay bound when the primary key changes. Clearing the command disables its aliases too. */
  aliases?: readonly CommandAlias[];
  hideFromSettings?: boolean;
  hideFromPalette?: boolean;
  ignoreInputs?: boolean;
  /** Only a shortcut pressed in the main workspace can invoke this command. Palette selection is explicit. */
  workspaceShortcut?: boolean;
  /** Capture before terminal widgets and modal roots consume global entry keys. */
  capture?: boolean;
  ignoreWhenCodeEditorFocused?: boolean;
  ignoreWhenBrowserFocused?: boolean;
  /**
   * While the shell shows another tab the task page stays mounted but hidden, and its commands stand down. A command
   * that is still the user's intent from there says so: 'run' = it acts on the shell itself; 'reveal' = bring the
   * task page forward, then run it there. Unset = it only means something on the task page.
   */
  whenSessionPageHidden?: 'run' | 'reveal';
}

/** Whether a command is named by a menu's own words (`labelKey`) is kept in its type, so the copy catalog can tell. */
type CommandEntry<K, D> = CommandDef & { id: K } & (D extends { labelKey: infer L extends string } ? { labelKey: L } : { labelKey?: undefined });

function defineCommands<const T extends Record<string, Omit<CommandDef, 'id'>>>(defs: T) {
  return Object.fromEntries(Object.entries(defs).map(([id, def]) => [id, { ...def, id }])) as {
    [K in keyof T]: CommandEntry<K, T[K]>;
  };
}

export const COMMANDS = defineCommands({
  'app.focusNextPane': {
    label: 'Focus Next Pane', description: 'Move right through the conversation list, My agents, topics and open panes',
    category: 'View', defaultHotkey: 'Mod+]', aliases: ['F6'], hideFromPalette: true, ignoreInputs: false,
  },
  'app.focusPreviousPane': {
    label: 'Focus Previous Pane', description: 'Move left through open panes, topics, My agents and the conversation list',
    category: 'View', defaultHotkey: 'Mod+[', aliases: ['Shift+F6'], hideFromPalette: true, ignoreInputs: false,
  },
  'app.settings': {
    whenSessionPageHidden: 'run',
    label: 'Open Settings',
    labelKey: 'appSettings.settings',
    description: 'Open application settings',
    iconKey: 'settings',
    defaultHotkey: 'Mod+,',
    category: 'Navigation',
  },
  'app.library': {
    whenSessionPageHidden: 'reveal',
    label: 'Open Marketplace',
    labelKey: 'apps.tabMarket',
    description: 'Open the Marketplace',
    iconKey: 'library',
    category: 'Apps',
  },
  'app.newSession': {
    whenSessionPageHidden: 'reveal',
    label: 'New member',
    labelKey: 'sidebar.newTask',
    description: 'Create a new agent in this group',
    iconKey: 'bolt',
    defaultHotkey: 'Mod+N',
    category: 'Create',
  },
  'app.sessionHistory': {
    whenSessionPageHidden: 'reveal',
    label: 'Restore / Import agents',
    labelKey: 'sessionImport.restoreOrImport',
    description: 'Restore archived {brand} agents, or import the Claude Code / Codex sessions on this computer',
    iconKey: 'history',
    category: 'Navigation',
  },
  'app.newGroupChat': {
    defaultHotkey: 'Mod+Shift+N',
    whenSessionPageHidden: 'run',
    label: 'New group chat',
    labelKey: 'sidebar.newGroupChat',
    description: 'Create a group chat',
    iconKey: 'users',
    category: 'Create',
  },
  'app.addContact': {
    whenSessionPageHidden: 'run',
    label: 'Add contact',
    labelKey: 'sidebar.addContact',
    description: 'Add a contact',
    iconKey: 'user-plus',
    category: 'Create',
  },
  'chat.newDirect': {
    hideFromPalette: true,
    label: 'New Direct Message',
    description: 'Choose a contact to message',
    category: 'Create',
  },
  'chat.markAllRead': {
    workspaceShortcut: true,
    label: 'Mark All as Read',
    description: 'Mark all conversations as read',
    iconKey: 'check-all',
    category: 'Navigation',
  },
  'session.switchModel': {
    label: 'Switch Model',
    description: 'Choose a model for the focused composer',
    iconKey: 'bot',
    category: 'Current Conversation',
    defaultHotkey: 'Mod+Shift+M',
  },
  'app.scheduled': {
    whenSessionPageHidden: 'reveal',
    label: 'Scheduled',
    labelKey: 'sidebar.scheduled',
    description: 'Open the scheduled tasks',
    iconKey: 'clock',
    category: 'Navigation',
  },
  'app.giveFeedback': {
    whenSessionPageHidden: 'run',
    label: 'Give Feedback',
    labelKey: 'main:shell.feedback',
    description: 'Send feedback to the Gugu team',
    iconKey: 'message-square-share',
    category: 'Diagnostics',
  },
  'app.toggleTheme': {
    whenSessionPageHidden: 'run',
    label: 'Toggle Theme',
    description: 'Switch between light and dark themes',
    iconKey: 'palette',
    category: 'View',
  },
  'app.navigateBack': {
    hideFromPalette: true,
    label: 'Go Back',
    description: 'Navigate to the previous location',
    iconKey: 'arrow-left',
    defaultHotkey: (platform) => platform === 'mac' ? undefined : 'Alt+ArrowLeft',
    category: 'Navigation',
  },
  'app.navigateForward': {
    hideFromPalette: true,
    label: 'Go Forward',
    description: 'Navigate to the next location',
    iconKey: 'arrow-right',
    defaultHotkey: (platform) => platform === 'mac' ? undefined : 'Alt+ArrowRight',
    category: 'Navigation',
  },
  'app.showKeyboardShortcuts': {
    aliases: [{ character: '?', region: 'navigation' }],
    whenSessionPageHidden: 'reveal',
    label: 'Keyboard Shortcuts',
    description: 'Show the keyboard shortcuts cheat sheet',
    iconKey: 'keyboard',
    defaultHotkey: 'Mod+/',
    category: 'Navigation',
  },
  'session.sideSession': {
    label: 'Side Chat',
    description: 'Fork the current agent into a temporary side chat',
    iconKey: 'message-square-plus',
    category: 'Current Conversation',
  },
  'session.sidebarChanges': {
    label: 'View Changes',
    description: 'Open the Review tab in the file panel',
    iconKey: 'file-diff',
    category: 'Current Conversation',
  },
  'session.sidebarFiles': {
    label: 'View Files',
    description: 'Open the Files tab in the file panel',
    iconKey: 'folder-open',
    category: 'Current Conversation',
  },
  'session.newTerminal': {
    label: 'New Terminal',
    description: 'Create a new terminal session',
    iconKey: 'square-terminal',
    defaultHotkey: 'Control+Shift+`',
    category: 'Create',
  },
  'session.openBrowser': {
    label: 'Open Browser',
    description: 'Open an in-app browser for this agent',
    iconKey: 'globe',
    category: 'Browser',
  },
  'session.browserGoBack': {
    label: 'Browser Back',
    description: 'Go back in the active browser tab',
    iconKey: 'arrow-left',
    category: 'Browser',
  },
  'session.browserGoForward': {
    label: 'Browser Forward',
    description: 'Go forward in the active browser tab',
    iconKey: 'arrow-right',
    category: 'Browser',
  },
  'session.browserReload': {
    label: 'Reload Browser',
    description: 'Reload the active browser tab',
    iconKey: 'refresh-cw',
    category: 'Browser',
  },
  'session.browserFocusUrl': {
    defaultHotkey: 'Mod+L',
    label: 'Focus Browser URL',
    description: 'Focus the URL field in the active browser tab',
    iconKey: 'text-cursor-input',
    category: 'Browser',
  },
  'session.browserOpenExternal': {
    label: 'Open Browser URL Externally',
    description: 'Open the active browser URL in the system browser',
    iconKey: 'external-link',
    category: 'Browser',
  },
  'session.browserCopyUrl': {
    label: 'Copy Browser URL',
    description: 'Copy the active browser URL',
    iconKey: 'copy',
    category: 'Browser',
  },
  'session.gitFetch': {
    label: 'Git Fetch',
    description: 'Fetch latest changes from remote',
    iconKey: 'git-pull-request',
    category: 'Git',
  },
  'session.gitPull': {
    label: 'Git Pull',
    description: 'Pull latest changes from remote',
    iconKey: 'arrow-down-to-line',
    category: 'Git',
  },
  'session.gitPush': {
    label: 'Git Push',
    description: 'Push commits to remote',
    iconKey: 'arrow-up-to-line',
    category: 'Git',
  },
  'session.focusComposer': {
    label: 'Focus Composer',
    description: 'Focus the message composer input',
    iconKey: 'text-cursor-input',
    defaultHotkey: 'Shift+Escape',
    category: 'Current Conversation',
    ignoreWhenCodeEditorFocused: true,
  },
  'session.addContext': {
    label: 'Add Context',
    description: 'Open the context picker for the active agent',
    iconKey: 'list-plus',
    category: 'Current Conversation',
    ignoreWhenCodeEditorFocused: true,
  },
  'session.stageAll': {
    label: 'Stage All Files',
    description: 'Stage all unstaged files',
    iconKey: 'git-commit',
    category: 'Git',
    ignoreWhenCodeEditorFocused: true,
  },
  'app.commandPalette': {
    aliases: ['Mod+P'],
    hideFromPalette: true,
    whenSessionPageHidden: 'reveal',
    capture: true,
    defaultHotkey: 'Mod+Shift+P',
    label: 'Command Palette',
    description: 'Open the command palette to run an available command',
    category: 'Navigation',
  },
  'app.quickSwitcher': {
    aliases: ['Mod+O'],
    hideFromPalette: true,
    whenSessionPageHidden: 'reveal',
    capture: true,
    defaultHotkey: 'Mod+K',
    label: 'Quick Switcher',
    description: 'Switch between agents, groups, and contacts',
    category: 'Navigation',
  },
  'app.globalSearch': {
    whenSessionPageHidden: 'reveal',
    capture: true,
    defaultHotkey: 'Mod+Shift+F',
    label: 'Search Messages',
    description: 'Search what was said in every chat and agent',
    iconKey: 'search',
    category: 'Navigation',
  },
  'app.searchPanel': {
    whenSessionPageHidden: 'reveal',
    hideFromSettings: true,
    hideFromPalette: true,
    label: 'Show Search Panel',
    description: 'Show the search panel with the search it holds',
    category: 'Navigation',
  },
  'app.toggleLeftSidebar': {
    defaultHotkey: 'Mod+Shift+S',
    label: 'Toggle Left Sidebar',
    description: 'Show or hide the left sidebar',
    iconKey: 'panel-left',
    category: 'View',
  },
  'session.tabNext': {
    hideFromPalette: true,
    aliases: ['Mod+Alt+ArrowRight'],
    defaultHotkey: 'Control+Tab',
    label: 'Next Tab',
    description: 'Switch to the next tab',
    category: 'Tab Navigation',
  },
  'session.tabPrev': {
    hideFromPalette: true,
    aliases: ['Mod+Alt+ArrowLeft'],
    defaultHotkey: 'Control+Shift+Tab',
    label: 'Previous Tab',
    description: 'Switch to the previous tab',
    category: 'Tab Navigation',
  },
  'session.tabClose': {
    defaultHotkey: 'Mod+W',
    label: 'Close Tab',
    description: 'Close the active tab',
    iconKey: 'square-x',
    category: 'Tab Navigation',
  },
  'session.tabReopen': {
    defaultHotkey: 'Mod+Shift+T',
    label: 'Reopen Closed Tab',
    description: 'Reopen the most recently closed tab',
    iconKey: 'undo',
    category: 'Tab Navigation',
  },
  'session.openAddMenu': {
    defaultHotkey: 'Mod+T',
    label: 'New Tab',
    description: 'Open the + menu of the focused pane',
    iconKey: 'square-plus',
    category: 'Tab Navigation',
  },
  'app.confirm': {
    hideFromPalette: true,
    defaultHotkey: 'Mod+Enter',
    label: 'Confirm',
    description: 'Confirm the current dialog action',
    category: 'Navigation',
  },
  'session.splitPane': {
    defaultHotkey: 'Mod+\\',
    label: 'Split Pane',
    description: 'Show the active tab side by side with the last one, or separate the pair',
    iconKey: 'columns-2',
    category: 'Tab Navigation',
  },
  'session.fullscreenTab': {
    defaultHotkey: 'Mod+Shift+Enter',
    label: 'Full Screen Tab',
    description: 'Let the active tab cover the whole workspace for now, or leave full screen (the layout stays as it is)',
    iconKey: 'expand',
    category: 'Tab Navigation',
  },
  'session.next': {
    hideFromPalette: true,
    defaultHotkey: 'Mod+ArrowDown',
    label: 'Next in Sidebar',
    description: 'Open the next row of the sidebar, in the order it shows them',
    category: 'Navigation',
    ignoreWhenCodeEditorFocused: true,
    ignoreWhenBrowserFocused: true,
  },
  'session.previous': {
    hideFromPalette: true,
    defaultHotkey: 'Mod+ArrowUp',
    label: 'Previous in Sidebar',
    description: 'Open the previous row of the sidebar, in the order it shows them',
    category: 'Navigation',
    ignoreWhenCodeEditorFocused: true,
    ignoreWhenBrowserFocused: true,
  },
  'session.leaveComposer': {
    hideFromPalette: true,
    defaultHotkey: 'Escape',
    label: 'Leave Composer',
    description: 'Move from the composer to the newest message, keeping the draft',
    category: 'Navigation',
    ignoreWhenCodeEditorFocused: true,
    ignoreWhenBrowserFocused: true,
  },
  'session.rename': {
    ignoreInputs: false,
    defaultHotkey: (platform) => sessionActionDefault('R', platform),
    label: 'Rename',
    labelKey: 'session.rename',
    description: 'Rename the highlighted agent in place',
    iconKey: 'pen',
    category: 'Navigation',
    ignoreWhenCodeEditorFocused: true,
    ignoreWhenBrowserFocused: true,
  },
  'session.pinHighlighted': {
    ignoreInputs: false,
    defaultHotkey: (platform) => sessionActionDefault('P', platform),
    label: 'Pin Agent',
    description: 'Pin or unpin the highlighted agent',
    iconKey: 'pin',
    category: 'Navigation',
    ignoreWhenCodeEditorFocused: true,
    ignoreWhenBrowserFocused: true,
  },
  'session.archiveHighlighted': {
    ignoreInputs: false,
    defaultHotkey: (platform) => sessionActionDefault('X', platform),
    label: 'Archive Highlighted Agent',
    description: 'Archive the highlighted agent (press twice to confirm)',
    iconKey: 'archive',
    category: 'Navigation',
    ignoreWhenCodeEditorFocused: true,
    ignoreWhenBrowserFocused: true,
  },
  'app.find': {
    hideFromPalette: true,
    capture: true,
    label: 'Find in Current View',
    description: 'Search the focused terminal or chat',
    category: 'Navigation',
    defaultHotkey: 'Mod+F',
    ignoreWhenCodeEditorFocused: true,
    ignoreWhenBrowserFocused: true,
  },
  'chat.rename': {
    label: 'Rename Group',
    description: 'Rename the focused group',
    iconKey: 'pen',
    category: 'Navigation',
  },
  'app.resourceMonitor': {
    whenSessionPageHidden: 'run',
    label: 'Resource Monitor',
    labelKey: 'palette.resourceMonitor',
    description: 'View application resource usage',
    iconKey: 'activity',
    category: 'Navigation',
  },
  'chat.nextUnread': {
    label: 'Next Unread Conversation',
    description: 'Open the next unread conversation in the list',
    iconKey: 'chevron-down',
    category: 'Navigation',
    defaultHotkey: 'Mod+Shift+ArrowDown',
  },
  'chat.previousUnread': {
    label: 'Previous Unread Conversation',
    description: 'Open the previous unread conversation in the list',
    iconKey: 'chevron-up',
    category: 'Navigation',
    defaultHotkey: 'Mod+Shift+ArrowUp',
  },
  'chat.scrollToTop': {
    label: 'Scroll to Top',
    description: 'Scroll the focused conversation to its first message',
    iconKey: 'arrow-up-to-line',
    category: 'Current Conversation',
  },
  'chat.scrollToBottom': {
    defaultHotkey: 'Mod+J',
    label: 'Jump to Latest',
    description: 'Scroll the focused conversation to its latest message',
    iconKey: 'arrow-down-to-line',
    category: 'Current Conversation',
  },
  'app.closeWindow': {
    hideFromPalette: true,
    defaultHotkey: 'Mod+W',
    label: 'Close Window',
    description: 'Close this window when no tab has the focus',
    category: 'Navigation',
    whenSessionPageHidden: 'run',
    ignoreWhenBrowserFocused: true,
  },
  'app.goContacts': {
    label: 'Go to Contacts',
    description: 'Show the contacts tab',
    iconKey: 'users',
    category: 'Navigation',
    whenSessionPageHidden: 'run',
  },
  'chat.select1': {
    hideFromPalette: true,
    label: 'Open Conversation 1',
    description: 'Open the conversation in position 1 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+1',
  },
  'chat.select2': {
    hideFromPalette: true,
    label: 'Open Conversation 2',
    description: 'Open the conversation in position 2 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+2',
  },
  'chat.select3': {
    hideFromPalette: true,
    label: 'Open Conversation 3',
    description: 'Open the conversation in position 3 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+3',
  },
  'chat.select4': {
    hideFromPalette: true,
    label: 'Open Conversation 4',
    description: 'Open the conversation in position 4 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+4',
  },
  'chat.select5': {
    hideFromPalette: true,
    label: 'Open Conversation 5',
    description: 'Open the conversation in position 5 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+5',
  },
  'chat.select6': {
    hideFromPalette: true,
    label: 'Open Conversation 6',
    description: 'Open the conversation in position 6 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+6',
  },
  'chat.select7': {
    hideFromPalette: true,
    label: 'Open Conversation 7',
    description: 'Open the conversation in position 7 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+7',
  },
  'chat.select8': {
    hideFromPalette: true,
    label: 'Open Conversation 8',
    description: 'Open the conversation in position 8 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+8',
  },
  'chat.select9': {
    hideFromPalette: true,
    label: 'Open Conversation 9',
    description: 'Open the conversation in position 9 of the list',
    category: 'Navigation',
    defaultHotkey: 'Mod+9',
  },
  // Accounts in their own processes: the account switcher in my menu (features/accounts/spaces.ts), personal first.
  'account.openMenu': {
    label: 'Open My Menu',
    description: 'Open my menu, with the accounts signed in on this computer',
    iconKey: 'user',
    category: 'Navigation',
    defaultHotkey: 'Mod+Shift+O',
    whenSessionPageHidden: 'run',
  },
  'account.switch1': {
    hideFromPalette: true,
    label: 'Switch to Account 1',
    description: 'Show the account in position 1 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+1',
    whenSessionPageHidden: 'run',
  },
  'account.switch2': {
    hideFromPalette: true,
    label: 'Switch to Account 2',
    description: 'Show the account in position 2 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+2',
    whenSessionPageHidden: 'run',
  },
  'account.switch3': {
    hideFromPalette: true,
    label: 'Switch to Account 3',
    description: 'Show the account in position 3 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+3',
    whenSessionPageHidden: 'run',
  },
  'account.switch4': {
    hideFromPalette: true,
    label: 'Switch to Account 4',
    description: 'Show the account in position 4 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+4',
    whenSessionPageHidden: 'run',
  },
  'account.switch5': {
    hideFromPalette: true,
    label: 'Switch to Account 5',
    description: 'Show the account in position 5 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+5',
    whenSessionPageHidden: 'run',
  },
  'account.switch6': {
    hideFromPalette: true,
    label: 'Switch to Account 6',
    description: 'Show the account in position 6 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+6',
    whenSessionPageHidden: 'run',
  },
  'account.switch7': {
    hideFromPalette: true,
    label: 'Switch to Account 7',
    description: 'Show the account in position 7 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+7',
    whenSessionPageHidden: 'run',
  },
  'account.switch8': {
    hideFromPalette: true,
    label: 'Switch to Account 8',
    description: 'Show the account in position 8 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+8',
    whenSessionPageHidden: 'run',
  },
  'account.switch9': {
    hideFromPalette: true,
    label: 'Switch to Account 9',
    description: 'Show the account in position 9 of my menu (personal first)',
    category: 'Navigation',
    defaultHotkey: 'Mod+Alt+9',
    whenSessionPageHidden: 'run',
  },
});

export type CommandId = keyof typeof COMMANDS;

/** Commands whose shown name is a menu's own entry (`labelKey`); every other command is named by `command.<id>`. */
export type MenuNamedCommandId = {
  [K in CommandId]: (typeof COMMANDS)[K] extends { labelKey: string } ? K : never;
}[CommandId];

const CONFIGURABLE_SHORTCUTS = (
  Object.entries(COMMANDS) as [
    CommandId,
    (typeof COMMANDS)[CommandId],
  ][]
).filter(([, def]) => !def.hideFromSettings);

export const SHORTCUTS_BY_CATEGORY = CONFIGURABLE_SHORTCUTS.reduce((acc, entry) => {
  const category = entry[1].category;
  acc.set(category, [...(acc.get(category) ?? []), entry]);
  return acc;
}, new Map<CommandCategory, [CommandId, (typeof COMMANDS)[CommandId]][]>(COMMAND_CATEGORIES.map(category => [category, []])));
