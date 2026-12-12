import { makeAutoObservable, observable } from 'mobx';
import { COMMANDS, type CommandId } from '@shared/commands';
import { SCOPE_LEVELS, type AppCommand, type CommandProvider } from './types';

const isHostCommand = (id: string): id is CommandId => Object.hasOwn(COMMANDS, id);

export class CommandRegistry {
  // The main renderer owns the React tree for every pop-out. Only global providers have no document.
  private providers = new Map<CommandProvider, Document | null>();
  private contexts = new Map<Document, HTMLElement>();
  /** Holders that own the keyboard outright for now (image viewer, the shortcut recorder). Shortcuts resume when the last lets go. */
  private pauses = 0;
  /**
   * Whether the task page is on screen. The gugu shell keeps it mounted but display-hidden on its other tabs; while hidden
   * only shell-surface providers answer, plus the commands whose definition says what to do then (`whenSessionPageHidden`).
   * The shell's providers then answer first: what is on screen wins over the hidden page for a command both answer.
   */
  sessionPageVisible = true;

  constructor() {
    makeAutoObservable<this, 'providers' | 'contexts' | 'pauses'>(this, {
      providers: observable.shallow, contexts: observable.shallow, pauses: true,
    });
  }

  register(provider: CommandProvider, owner = provider.scopeId === 'app' ? null : globalThis.document): () => void {
    this.providers.set(provider, owner);
    return () => { this.providers.delete(provider); };
  }

  get shortcutsPaused(): boolean {
    return this.pauses > 0;
  }

  /** Stop answering shortcuts until the returned release is called; holders nest. */
  pauseShortcuts(): () => void {
    this.pauses += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pauses -= 1;
    };
  }

  setSessionPageVisible(visible: boolean): void {
    this.sessionPageVisible = visible;
  }

  setContext(element: HTMLElement): void {
    if (!element.closest('[role="menu"], [cmdk-root]')) {
      this.contexts.set(element.ownerDocument, element);
    }
  }

  clearContext(doc: Document): void {
    this.contexts.delete(doc);
  }

  get contextElement(): HTMLElement | null {
    return this.contexts.get(globalThis.document) ?? null;
  }

  dispatch(id: CommandId, session?: { projectId: string; sessionId: string }, doc = globalThis.document): boolean {
    const commands = doc === globalThis.document ? this.activeCommands : this.commandsFor(doc);
    const command = commands.find((item) => item.id === id && item.enabled !== false);
    if (!command) return false;
    return command.execute(session) !== false;
  }

  get activeCommands(): AppCommand[] {
    return this.commandsFor(globalThis.document);
  }

  commandsFor(doc: Document): AppCommand[] {
    const context = this.contexts.get(doc) ?? null;
    const providers = [...this.providers]
      .filter(([, owner]) => owner === null || owner === doc)
      .map(([provider, owner]) => ({
        provider,
        onScreen: this.sessionPageVisible || provider.surface === 'shell' || (owner !== null && owner !== globalThis.document),
      }))
      .sort((a, b) => Number(b.onScreen) - Number(a.onScreen) || SCOPE_LEVELS[b.provider.scopeId] - SCOPE_LEVELS[a.provider.scopeId]);
    return providers.filter(({ provider }) => !provider.isActive || provider.isActive(context))
      .flatMap(({ provider, onScreen }) => {
        const commands = provider.getCommands();
        if (onScreen) return commands;
        return commands.filter((command) => isHostCommand(command.id) && COMMANDS[command.id].whenSessionPageHidden !== undefined);
      });
  }
}

export const commandRegistry = new CommandRegistry();
