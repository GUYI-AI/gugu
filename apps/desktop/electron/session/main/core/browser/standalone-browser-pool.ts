import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isBrowserPartition } from './webview-security';

export type StandaloneHostCommand = (method: string, params?: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
export type StandaloneProfilePage = { state(): { url: string } };
export type StandalonePoolPage = { hostCommand?(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> };
export type StandaloneBrowserDriver<Page, Screen extends StandaloneProfilePage> = {
  pageFor(id: string, url: string | undefined, signal: AbortSignal, popup?: string): Promise<Page>;
  existingPage(id: string): Promise<Screen | null>;
  closeSession(id: string): Promise<void>;
  /** Settles successfully only after the owned process exits. */
  dispose(): Promise<void>;
};
type Installation = { executable: string; version: string };
type Options<Page, Screen extends StandaloneProfilePage> = {
  profilesRoot: string;
  installation(): Promise<Installation | null>;
  create(input: Installation & { profile: string }): StandaloneBrowserDriver<Page, Screen>;
};
type Entry<Page, Screen extends StandaloneProfilePage> = {
  browser: StandaloneBrowserDriver<Page, Screen>;
  tabs: Set<string>;
  closing?: Promise<void>;
};
type ProfileHost = (operation: (command: StandaloneHostCommand) => Promise<void>) => Promise<void>;
type OpenTab = { browserId: string; partition: string; url?: string; popup?: string; signal: AbortSignal };
const PROFILE_TAB = 'profile-data:';

/** One Chrome process per existing profile. A directory cannot reopen while its old process is closing. */
export class StandaloneBrowserPool<Page extends StandalonePoolPage, Screen extends StandaloneProfilePage> {
  private readonly profiles = new Map<string, Entry<Page, Screen>>();
  private readonly partitionsByTab = new Map<string, string>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private disposed = false;

  constructor(private readonly options: Options<Page, Screen>) {
    if (!path.isAbsolute(options.profilesRoot)) throw new Error('Standalone browser profiles need an absolute directory');
  }

  get inUse(): boolean { return this.profiles.size > 0 || this.partitionsByTab.size > 0 || this.pending.size > 0; }
  get livePartitions(): readonly string[] { return [...this.profiles.keys()]; }

  directoryFor(partition: string): string {
    if (!isBrowserPartition(partition)) throw new Error('Invalid standalone browser profile');
    return path.join(this.options.profilesRoot, createHash('sha256').update(partition).digest('hex').slice(0, 16));
  }

  reserveTab(browserId: string, partition: string): void {
    if (!browserId.trim() || browserId.length > 256 || browserId.startsWith(PROFILE_TAB) || !isBrowserPartition(partition)) {
      throw new Error('Invalid standalone browser tab');
    }
    if (this.disposed) throw new Error('The standalone browser pool is closed');
    const previous = this.partitionsByTab.get(browserId);
    if (previous && previous !== partition) throw new Error('The browser tab belongs to another profile');
    this.partitionsByTab.set(browserId, partition);
  }

  async pageFor(input: OpenTab): Promise<Page> {
    input.signal.throwIfAborted();
    const hadReservation = this.partitionsByTab.has(input.browserId);
    this.reserveTab(input.browserId, input.partition);
    return this.serial(input.partition, async () => {
      try {
        this.reserveTab(input.browserId, input.partition);
        return await this.open(input);
      } catch (error) {
        if (!hadReservation && this.partitionsByTab.get(input.browserId) === input.partition && !this.profiles.get(input.partition)?.tabs.has(input.browserId)) {
          this.partitionsByTab.delete(input.browserId);
        }
        throw error;
      }
    });
  }

  async existingPage(browserId: string): Promise<Screen | null> {
    const partition = this.partitionsByTab.get(browserId);
    const entry = partition ? this.profiles.get(partition) : undefined;
    return entry?.tabs.has(browserId) ? entry.browser.existingPage(browserId) : null;
  }

  async closeTab(browserId: string): Promise<void> {
    const partition = this.partitionsByTab.get(browserId);
    if (!partition) return;
    await this.serial(partition, async () => {
      await this.closePage(partition, browserId);
      this.partitionsByTab.delete(browserId);
    });
  }

  /** Close the real tabs and process, mutate the idle profile, then reopen tabs at their previous URLs. */
  async resetProfile(partition: string, clean: (withHost: ProfileHost) => Promise<void>): Promise<void> {
    this.directoryFor(partition);
    await this.serial(partition, async () => {
      if (this.disposed) throw new Error('The standalone browser pool is closed');
      const entry = this.profiles.get(partition);
      const reopen = [];
      if (entry) {
        if (entry.closing) await entry.closing;
        for (const browserId of entry.tabs) {
          const url = (await entry.browser.existingPage(browserId))?.state().url;
          reopen.push({ browserId, url });
        }
        for (const { browserId } of reopen) await this.closePage(partition, browserId);
      }
      const errors = [];
      try { await clean(operation => this.withHost(partition, operation)); } catch (error) { errors.push(error); }
      for (const tab of reopen) {
        try { await this.open({ ...tab, partition, signal: AbortSignal.timeout(30_000) }); }
        catch (error) { errors.push(error); }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, 'The profile could not be cleared and reopened');
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled(this.pending.values());
    for (const [partition, entry] of this.profiles) {
      await entry.browser.dispose();
      this.profiles.delete(partition);
    }
    this.partitionsByTab.clear();
  }

  private async open(input: OpenTab): Promise<Page> {
    if (this.disposed) throw new Error('The standalone browser pool is closed');
    input.signal.throwIfAborted();
    let entry = this.profiles.get(input.partition);
    if (entry?.closing) {
      await entry.closing;
      entry = this.profiles.get(input.partition);
    }
    if (!entry) {
      const installation = await this.options.installation();
      input.signal.throwIfAborted();
      if (this.disposed) throw new Error('The standalone browser pool is closed');
      if (!installation) throw new Error('The standalone browser is not installed');
      entry = { browser: this.options.create({ ...installation, profile: this.directoryFor(input.partition) }), tabs: new Set() };
      this.profiles.set(input.partition, entry);
    }
    const alreadyOpen = entry.tabs.has(input.browserId);
    entry.tabs.add(input.browserId);
    try { return await entry.browser.pageFor(input.browserId, input.url, input.signal, input.popup); }
    catch (error) {
      if (!alreadyOpen) await this.closePage(input.partition, input.browserId);
      throw error;
    }
  }

  private async withHost(partition: string, operation: (command: StandaloneHostCommand) => Promise<void>): Promise<void> {
    const id = PROFILE_TAB + randomUUID();
    try {
      const page = await this.open({ browserId: id, partition, signal: AbortSignal.timeout(30_000) });
      if (!page.hostCommand) throw new Error('The standalone browser host connection is unavailable');
      const hostCommand = page.hostCommand.bind(page);
      await operation((method, params = {}, signal) => hostCommand(method, params, signal));
    } finally {
      const entry = this.profiles.get(partition);
      // The temporary page owns the reset's entire driver. Retire the process rather
      // than waiting on another command reply from the transport that may have stalled.
      if (entry?.tabs.has(id)) {
        entry.closing = entry.browser.dispose();
        await entry.closing;
        this.profiles.delete(partition);
      }
    }
  }

  private async closePage(partition: string, browserId: string): Promise<void> {
    const entry = this.profiles.get(partition);
    if (!entry?.tabs.has(browserId)) return;
    await entry.browser.closeSession(browserId);
    entry.tabs.delete(browserId);
    if (entry.tabs.size) return;
    entry.closing = entry.browser.dispose();
    await entry.closing;
    this.profiles.delete(partition);
  }

  private async serial<T>(partition: string, work: () => Promise<T>): Promise<T> {
    const current = (this.pending.get(partition) ?? Promise.resolve()).then(work, work);
    this.pending.set(partition, current);
    try { return await current; } finally {
      if (this.pending.get(partition) === current) this.pending.delete(partition);
    }
  }
}
