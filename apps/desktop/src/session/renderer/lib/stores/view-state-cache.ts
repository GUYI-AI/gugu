import { rpc } from '@renderer/lib/ipc';
import { createSelectStore } from '@/lib/selectStore';
import { replicaAccount } from '@/lib/replica';
import { observeRendererSession } from '@/lib/sessionPublication';
import { log } from '@renderer/utils/logger';
import { FIRST_FRAME_GLOBAL } from '../../../../../shared/first-frame';
import { viewStateModelOf } from './view-state-models';
import { isLegacyLayoutKey } from '@/lib/workspace/workspace-migration';

/**
 * Where the view state (③ in the client state model: drafts, reading positions, tabs, what is folded) is kept:
 * - desktop: the account's session database, read (`load`, once per account shown) and written over the same RPC, so
 *   whichever process holds that database answers both: the window, or the account's own (account-process-routes.ts).
 *   That process writes behind and flushes on every way out;
 * - the web page and the phone have no such process: localStorage, one key per entry, stamped for the order, all here at once.
 */
interface ViewStateStorage {
  /** Every entry, oldest write first: here at once, or read when an account is shown (null: the host has another's data open). */
  entries: Record<string, unknown> | ((account: string) => Promise<Record<string, unknown> | null>);
  save(key: string, value: unknown): void;
  del(key: string): void;
}

const notStored = (key: string) => (error: unknown) => log.error('view state not stored', { key, error: String(error) });

function sessionHostStorage(): ViewStateStorage {
  // The request is sent before this returns; the host holds it from then on, so a quit right after keeps it.
  const send = (key: string, write: () => Promise<void>) => {
    try {
      write().catch(notStored(key));
    } catch (error) {
      notStored(key)(error);
    }
  };
  return {
    entries: (account) => rpc.viewState.getAll(account),
    save: (key, value) => send(key, () => rpc.viewState.save(key, value)),
    del: (key) => send(key, () => rpc.viewState.del(key)),
  };
}

const LOCAL_PREFIX = 'gugu.view-state:';
function localStorageStorage(): ViewStateStorage {
  const stored: Array<[string, number, unknown]> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (!name?.startsWith(LOCAL_PREFIX)) continue;
    try {
      const { at, value } = JSON.parse(localStorage.getItem(name) ?? '') as { at: number; value: unknown };
      stored.push([name.slice(LOCAL_PREFIX.length), at, value]);
    } catch {
      log.error('stored view state is malformed; not restored', { key: name });
    }
  }
  let clock = 0;
  return {
    entries: Object.fromEntries(stored.sort((a, b) => a[1] - b[1]).map(([key, , value]) => [key, value])),
    save: (key, value) => {
      try {
        localStorage.setItem(LOCAL_PREFIX + key, JSON.stringify({ at: (clock = Math.max(clock + 1, Date.now())), value }));
      } catch (error) {
        // The page's whole storage is full (about 5 MB): nothing is evicted to make room, it is said with what fills it.
        if (isQuotaExceeded(error)) log.error('local storage is full: view state not stored', { key, largest: largestLocalEntries(10) });
        else notStored(key)(error);
      }
    },
    del: (key) => localStorage.removeItem(LOCAL_PREFIX + key),
  };
}

/** The browser's own word for a full storage (Firefox's older name too). */
const isQuotaExceeded = (error: unknown) => ['QuotaExceededError', 'NS_ERROR_DOM_QUOTA_REACHED'].includes((error as { name?: unknown } | null)?.name as string);

/** The largest localStorage entries, by serialized length (what fills the page's storage when it is full). */
function largestLocalEntries(count: number): Array<{ key: string; length: number }> {
  const sizes: Array<{ key: string; length: number }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key) sizes.push({ key, length: key.length + (localStorage.getItem(key)?.length ?? 0) });
  }
  return sizes.sort((a, b) => b.length - a.length).slice(0, count);
}

/**
 * The renderer's view state, all of it in memory before anything of the account is drawn (ViewStateGate). `read` is a
 * Map lookup; `write` changes the entry, tells its readers (`changes`, for useSelect) and hands it to the storage. The Map keeps write order, which is
 * the order a model over its cap evicts in (view-state-models.ts). An entry marked `persist: false` lives in memory only
 * (a settings dialog's unsaved edit: losing it on restart is by design).
 *
 * @@@view-state-held - "not read yet" is never "nothing stored": a node is written whole from what is in memory, so a
 * write over entries not read would erase them. Until the shown account's entries are here (`holds`) nothing persisted
 * is written, and what reads or moves stored state at module load waits for `onAccount` / `whenHeld`.
 */
class ViewStateCache {
  private readonly map = new Map<string, unknown>();
  private readonly memory = new Map<string, unknown>();
  /** Serialized size of each stored entry, in write order (an entry over its model's cap is in `map` but not here). */
  private readonly sizes = new Map<string, number>();
  private readonly overCap = new Set<string>();
  /** Layout stored before the workspace: held, unread, until the workspace moves it in (lib/workspace). */
  private readonly legacy = new Map<string, unknown>();
  /** Bumped on every change; readers select their entry through it (useSelect). */
  readonly changes = createSelectStore(0);

  /** Whose entries are here: `all` = every account's from the start (localStorage), null = none read yet. */
  private held: 'all' | { account: string } | null = null;
  private loading: symbol | null = null;
  private readonly waiting: Array<() => void> = [];
  private readonly accountListeners = new Set<(account: string | null) => void>();
  /** The account `accountListeners` were last told of; undefined before the first. */
  private told: string | null | undefined;

  constructor(private readonly storage: ViewStateStorage) {
    if (typeof storage.entries === 'function') return;
    this.take(storage.entries);
    this.held = 'all';
    this.told = replicaAccount().id;
  }

  private take(entries: Record<string, unknown>): void {
    this.map.clear();
    this.sizes.clear();
    this.overCap.clear();
    this.legacy.clear();
    // Entries stored before their caps existed (or by a model since removed) are held to the caps now.
    for (const [key, value] of Object.entries(entries)) {
      if (viewStateModelOf(key)) this.put(key, value, false);
      else if (isLegacyLayoutKey(key)) this.legacy.set(key, value);
      else this.storage.del(key);
    }
  }

  /** Whether this account's entries are here (none are kept for no account). */
  holds(account: string | null): boolean {
    return account === null || this.held === 'all' || this.held?.account === account;
  }

  /**
   * Reads the entries of `account`, the one now shown, in place of those of the one before. Rejects when they could not
   * be read; one overtaken by a later call changes nothing. False, with nothing held: the app has yet to start again on
   * this account's data.
   */
  async load(account: string): Promise<boolean> {
    if (typeof this.storage.entries !== 'function') return true;
    const run = this.loading = Symbol(account);
    this.held = null;
    this.told = undefined;
    let entries: Record<string, unknown> | null;
    try {
      entries = await this.storage.entries(account);
    } catch (error) {
      if (this.loading !== run) return true;
      throw error;
    }
    if (this.loading !== run) return true;
    if (!entries) return false;
    this.take(entries);
    this.held = { account };
    // What waited moves old values in; the followers told next read them with the rest.
    for (const waiting of this.waiting.splice(0)) waiting();
    this.tellAccount();
    this.changed();
    return true;
  }

  /** Runs once stored entries are here: at once, or when the first account's are read. */
  whenHeld(run: () => void): void {
    if (this.held) run();
    else this.waiting.push(run);
  }

  /** Called with the account each time another one's entries are here to be read (null: signed out). */
  onAccount(listener: (account: string | null) => void): () => void {
    this.accountListeners.add(listener);
    return () => { this.accountListeners.delete(listener); };
  }

  /** The replica's account may have changed: nothing is held until the new one's entries are here; then its followers hear of it. */
  tellAccount(): void {
    const account = replicaAccount().id;
    if (!this.holds(account)) {
      this.held = null;
      return;
    }
    if (account === this.told) return;
    this.told = account;
    for (const listener of [...this.accountListeners]) listener(account);
  }

  read(key: string, persist = true): unknown {
    return persist ? this.map.get(key) : this.memory.get(key);
  }

  /** Every persisted key starting with `prefix`, oldest write first. */
  keys(prefix: string): string[] {
    return [...this.map.keys()].filter((key) => key.startsWith(prefix));
  }

  /** Write an entry (undefined = drop it) and tell its readers. */
  write(key: string, value: unknown, persist = true): void {
    if (!persist) {
      if (value === undefined) this.memory.delete(key);
      else this.memory.set(key, value);
      this.changed();
      return;
    }
    if (!this.held) {
      log.error('view state written before the account\'s entries were read; not kept', { key });
      return;
    }
    const had = this.map.delete(key);
    if (value === undefined) {
      if (!had) return;
      this.sizes.delete(key);
      this.overCap.delete(key);
      this.storage.del(key);
      this.changed();
      return;
    }
    this.put(key, value, true);
    this.changed();
  }

  private put(key: string, value: unknown, save: boolean): void {
    const model = viewStateModelOf(key);
    if (!model) throw new Error(`view state "${key}" belongs to no model: declare its caps in view-state-models.ts`);
    this.map.set(key, value);
    const bytes = key.length + JSON.stringify(value).length;
    if (bytes > model.maxBytes) {
      // The last stored copy stays (an older draft beats none after a restart); said once per entry, not per keystroke.
      if (!this.overCap.has(key)) log.error('view state entry over its cap; kept in memory, the last stored copy stays', { model: model.name, key, bytes, maxBytes: model.maxBytes });
      this.overCap.add(key);
      return;
    }
    this.overCap.delete(key);
    this.sizes.delete(key);
    this.sizes.set(key, bytes);
    if (save) this.storage.save(key, value);
    // Oldest first, never the entry just written, until the model fits both caps.
    const own = [...this.sizes].filter(([other]) => model.match.test(other));
    let count = own.length, total = own.reduce((sum, [, size]) => sum + size, 0);
    for (const [evicted, size] of own) {
      if (evicted === key || (count <= model.maxEntries && total <= model.maxBytes)) break;
      this.map.delete(evicted);
      this.sizes.delete(evicted);
      this.storage.del(evicted);
      count -= 1;
      total -= size;
    }
  }

  /** The layout entries stored before the workspace, for it to move in once (lib/workspace/workspace.ts). */
  takeLegacyLayout(): ReadonlyMap<string, unknown> {
    return new Map(this.legacy);
  }

  /** An old layout entry moved into the workspace: it leaves the storage. */
  dropLegacy(key: string): void {
    if (this.legacy.delete(key)) this.storage.del(key);
  }

  /** Drop every persisted entry whose key starts with `prefix` (a conversation left or deleted). */
  forget(prefix: string): void {
    if (!this.held) return;
    for (const key of this.keys(prefix)) {
      this.map.delete(key);
      this.sizes.delete(key);
      this.storage.del(key);
    }
    this.changed();
  }

  /** The in-memory entries whose key starts with `prefix` leave (an account signing out takes its unsaved edits). */
  forgetMemory(prefix: string): void {
    for (const key of [...this.memory.keys()]) if (key.startsWith(prefix)) this.memory.delete(key);
    this.changed();
  }

  private changed(): void {
    this.changes.publish(this.changes.get() + 1);
    this.changes.notify();
  }
}

// No window (a node test importing this): nothing to keep across runs.
const inNode: ViewStateStorage = { entries: {}, save: () => {}, del: () => {} };
const desktop = typeof window !== 'undefined' && FIRST_FRAME_GLOBAL in window;
export const viewStateCache = new ViewStateCache(
  desktop ? sessionHostStorage() : typeof localStorage === 'undefined' ? inNode : localStorageStorage(),
);
observeRendererSession(() => viewStateCache.tellAccount());
