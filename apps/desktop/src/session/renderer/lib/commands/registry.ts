import { makeAutoObservable, observable } from 'mobx';
import { COMMANDS, type CommandId } from '@shared/commands';
import { SCOPE_LEVELS, type AppCommand, type CommandProvider } from './types';

const isHostCommand = (id: string): id is CommandId => Object.hasOwn(COMMANDS, id);

export class CommandRegistry {
  // The main renderer owns the React tree for every pop-out. Only global providers have no document.
  // @@@providers-not-observable - a plain Map: commands are looked up when a key or the palette asks, nothing reacts to
  // the set. As a mobx map, a read inside a derivation outside any reaction left a never-removed hasMap_ entry per
  // provider, and every provider holds its component's closures (Air 12-16 heap: 126 entries for 28 live providers,
  // pinning unmounted chat panels with their whole message lists).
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
      providers: false, contexts: observable.shallow, pauses: true,
    });
  }

  register(provider: CommandProvider, owner = provider.scopeId === 'app' ? null : globalThis.document): () => void {
    this.providers.set(provider, owner);
    return () => { this.providers.delete(provider); };
  }

  /** Providers registered now (registry check: back to what it was once their components unmount). */
  get providerCount(): number {
    return this.providers.size;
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

  /** Providers are already ordered by document, visibility and scope. Decide once, before any action runs. */
  resolve(doc: Document, matches: (id: AppCommand['id']) => boolean, event?: KeyboardEvent) {
    return this.commandsFor(doc, event).find(command => matches(command.id));
  }

  dispatch(id: AppCommand['id'] | readonly CommandId[], session?: { projectId: string; sessionId: string }, doc = globalThis.document): boolean {
    const command = this.resolve(doc, candidate => typeof id === 'string'
      ? candidate === id : isHostCommand(candidate) && id.includes(candidate));
    if (!command) return false;
    command.execute(session);
    return true;
  }

  /** Capture only the labels and IDs offered at the time the palette opens, never a component's callbacks. */
  palette(doc: Document) {
    return { doc, commands: this.commandsFor(doc).map(({ id, label, description, hideFromPalette }) =>
      ({ id, label, description, hideFromPalette })) };
  }

  commandsFor(doc: Document, event?: KeyboardEvent): AppCommand[] {
    const context = this.contexts.get(doc) ?? null;
    const providers = [...this.providers]
      .filter(([, owner]) => owner === null || owner === doc)
      .map(([provider, owner]) => ({
        provider,
        onScreen: this.sessionPageVisible || provider.surface === 'shell' || (owner !== null && owner !== globalThis.document),
      }))
      .sort((a, b) => Number(b.onScreen) - Number(a.onScreen) || SCOPE_LEVELS[b.provider.scopeId] - SCOPE_LEVELS[a.provider.scopeId]);
    const seen = new Set<string>();
    return providers.filter(({ provider }) => !provider.isActive || provider.isActive(context))
      .flatMap(({ provider, onScreen }) => {
        const commands = provider.getCommands(doc, event);
        if (onScreen) return commands;
        return commands.filter((command) => isHostCommand(command.id) && COMMANDS[command.id].whenSessionPageHidden !== undefined);
      })
      .filter(({ id, enabled }) => {
        if (enabled === false || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
  }
}

export const commandRegistry = new CommandRegistry();
