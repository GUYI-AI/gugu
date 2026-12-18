import type { WebContents } from 'electron';
import { log } from '@main/lib/logger';
import { annotationConversationKey, type AnnotationConversation } from '@shared/browser-annotation';
import type { AppSettings } from '@shared/core/app-settings';
import { COMMANDS, type CommandId } from '@shared/commands';
import { effectiveAliases, getEffectiveHotkey } from '@shared/effective-hotkey';
import type { PageTarget } from './server-session-browser';

type RegisteredBrowserSession = {
  browserId: string;
  partition: string;
  /** #7191 这个页签开在哪条会话里 —— 会话的 agent 只拿得到自己会话的页签。新建任务的草稿面板不带。 */
  sessionId?: string;
  conversation?: AnnotationConversation;
};

export class BrowserWebContentsRegistry {
  private readonly sessionsByBrowserId = new Map<string, RegisteredBrowserSession>();
  private readonly targets = new Map<string, PageTarget>();
  private activeBrowserId: string | null = null;
  private readonly lastActiveAt = new Map<string, number>();
  private browserShortcuts = getBrowserShortcuts();

  partition(browserId: string) { return this.sessionsByBrowserId.get(browserId)?.partition; }

  bind(browserId: string, target: PageTarget): void {
    if (!this.sessionsByBrowserId.has(browserId)) throw new Error('This browser tab was closed');
    this.targets.set(browserId, target);
    target.once('destroyed', () => {
      if (this.targets.get(browserId) === target) this.targets.delete(browserId);
    });
  }

  target(browserId: string): PageTarget | undefined {
    const target = this.targets.get(browserId);
    return target && !target.isDestroyed() ? target : undefined;
  }

  require(browserId: string): PageTarget {
    const target = this.target(browserId);
    if (!target) throw new Error('This browser page is no longer available');
    return target;
  }

  registerSession(input: RegisteredBrowserSession): void {
    const conversation = input.conversation ?? (input.sessionId ? { kind: 'session' as const, sessionId: input.sessionId } : undefined);
    const sessionId = conversation?.kind === 'session' ? conversation.sessionId : undefined;
    this.sessionsByBrowserId.set(input.browserId, Object.freeze({ ...input, sessionId, conversation }));
  }

  browserForConversation(browserId: string, conversation: AnnotationConversation): PageTarget | undefined {
    const owner = this.sessionsByBrowserId.get(browserId)?.conversation;
    if (!owner || annotationConversationKey(owner) !== annotationConversationKey(conversation)) return undefined;
    return this.target(browserId);
  }

  unregisterSession(browserId: string): void {
    this.targets.delete(browserId);
    this.sessionsByBrowserId.delete(browserId);
    this.lastActiveAt.delete(browserId);
    if (this.activeBrowserId === browserId) this.activeBrowserId = null;
  }

  setKeyboardSettings(keyboard: AppSettings['keyboard']): void {
    this.browserShortcuts = getBrowserShortcuts(keyboard);
  }

  bindAppShortcuts(contents: WebContents, onCommand: (id: CommandId) => boolean, onTab?: (direction: 'next' | 'previous') => boolean): void {
    contents.on('before-input-event', (event, input) => {
      const command = getBrowserShortcutKey(input, this.browserShortcuts);
      if (command === 'session.tabNext' || command === 'session.tabPrev') {
        const direction = command === 'session.tabNext' ? 'next' : 'previous';
        if (onTab?.(direction)) { event.preventDefault(); return; }
      }
      if (command && onCommand(command)) event.preventDefault();
    });
  }

  get registeredPartitions(): ReadonlySet<string> {
    return new Set(Array.from(this.sessionsByBrowserId.values(), ({ partition }) => partition));
  }

  /** 这个页签登记过、用的是这份配置(建网页之前核对:网页只开在登记过的页签与配置里)。 */
  isRegistered(browserId: string, partition: string): boolean {
    return this.sessionsByBrowserId.get(browserId)?.partition === partition;
  }

  isRegisteredForSession(browserId: string, sessionId: string, partition: string): boolean {
    const registered = this.sessionsByBrowserId.get(browserId);
    return registered?.partition === partition && registered.sessionId === sessionId;
  }


  browsersOfSession(sessionId: string): { browserId: string; webContents: PageTarget }[] {
    const found: { browserId: string; webContents: PageTarget; at: number }[] = [];
    for (const [browserId, registered] of this.sessionsByBrowserId) {
      if (registered.sessionId !== sessionId) continue;
      const webContents = this.target(browserId);
      if (!webContents || webContents.isDestroyed()) continue;
      found.push({ browserId, webContents, at: this.lastActiveAt.get(browserId) ?? 0 });
    }
    return found.sort((a, b) => b.at - a.at).map(({ browserId, webContents }) => ({ browserId, webContents }));
  }

  setActiveBrowser(browserId: string | null): void {
    if (browserId !== null && !this.sessionsByBrowserId.has(browserId)) return;
    this.activeBrowserId = browserId;
    if (browserId !== null) this.lastActiveAt.set(browserId, Date.now());
  }

  getActiveBrowser(): string | null {
    return this.activeBrowserId;
  }

}

export const browserWebContentsRegistry = new BrowserWebContentsRegistry();

type ParsedShortcut = {
  key: string;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  control: boolean;
};

function getBrowserShortcuts(
  keyboard?: AppSettings['keyboard']
): Map<CommandId, ParsedShortcut[]> {
  const shortcuts = new Map<CommandId, ParsedShortcut[]>();
  for (const commandId of Object.keys(COMMANDS) as CommandId[]) {
    if (COMMANDS[commandId].ignoreWhenBrowserFocused) {
      continue;
    }

    const hotkey = getEffectiveHotkey(commandId, keyboard);
    const parsed: ParsedShortcut[] = [];
    for (const binding of [hotkey, ...effectiveAliases(commandId, keyboard)]) {
      // Browser content cannot own a navigation-region alias.
      if (!binding || typeof binding !== 'string' && binding.region === 'navigation') continue;
      const shortcut = parseShortcut(typeof binding === 'string' ? binding : binding.character);
      if (shortcut) parsed.push(shortcut);
      else log.warn('Invalid browser app shortcut', { commandId, shortcut: binding });
    }
    if (parsed.length) shortcuts.set(commandId, parsed);
  }
  return shortcuts;
}

function getBrowserShortcutKey(
  input: Electron.Input,
  shortcuts: ReadonlyMap<CommandId, ParsedShortcut[]>
): CommandId | null {
  if (input.type !== 'keyDown' || input.isComposing) return null;
  for (const [commandId, bindings] of shortcuts) {
    if (bindings.some(parsed =>
      normalizeInputKey(input.key) === parsed.key &&
      Boolean(input.shift) === parsed.shift &&
      Boolean(input.alt) === parsed.alt &&
      Boolean(input.meta) === parsed.meta &&
      Boolean(input.control) === parsed.control
    )) {
      return commandId;
    }
  }
  return null;
}

function parseShortcut(shortcut: string): {
  key: string;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  control: boolean;
} | null {
  const parts = shortcut
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
  const key = parts.pop();
  if (!key) return null;
  const modifiers = { shift: false, alt: false, meta: false, control: false };
  for (const part of parts) {
    switch (part.toLowerCase()) {
      case 'shift':
        modifiers.shift = true;
        break;
      case 'alt':
      case 'option':
        modifiers.alt = true;
        break;
      case 'meta':
      case 'cmd':
      case 'command':
        modifiers.meta = true;
        break;
      case 'ctrl':
      case 'control':
        modifiers.control = true;
        break;
      case 'mod':
        if (process.platform === 'darwin') modifiers.meta = true;
        else modifiers.control = true;
        break;
      default:
        return null;
    }
  }
  return { key: normalizeInputKey(key), ...modifiers };
}

function normalizeInputKey(key: string): string {
  return key.toLowerCase();
}
