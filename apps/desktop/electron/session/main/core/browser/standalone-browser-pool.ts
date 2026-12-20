import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { anySignal } from '@gugu/core/shared/anySignal';
import { isBrowserPartition } from './webview-security';

export type StandaloneHostCommand = (method: string, params?: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
export type StandaloneProfilePage = {
  state(): { url: string };
  on?(event: 'state', listener: () => void): unknown;
  off?(event: 'state', listener: () => void): unknown;
};
export type StandalonePoolPage = { hostCommand?(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> };
export type StandaloneBrowserDriver<Page, Screen extends StandaloneProfilePage> = {
  pageFor(id: string, url: string | undefined, signal: AbortSignal, popup?: string): Promise<Page>;
  existingPage(id: string): Promise<Screen | null>;
  closeSession(id: string): Promise<void>;
  /** Settles successfully only after the owned process exits. */
  dispose(): Promise<void>;
};
type Installation = { executable: string; version: string };
export type ProfileHost = (operation: (command: StandaloneHostCommand) => Promise<void>) => Promise<void>;
export type PrepareProfile = (input: { partition: string; browserId: string; directory: string; withHost: ProfileHost }) => Promise<void>;
type Options<Page, Screen extends StandaloneProfilePage> = {
  profilesRoot: string;
  installation(): Promise<Installation | null>;
  create(input: Installation & { profile: string }): StandaloneBrowserDriver<Page, Screen>;
  /** Runs in the Chrome process a tab starts, before that tab's page opens; later tabs join without it. */
  prepareProfile?: PrepareProfile;
};
type Reservation = { partition: string; opens: number; closes: number; explicit?: boolean; retiring?: boolean; retired?: boolean };
type Tab<Screen> = { url?: string; owner?: Reservation; screen?: Screen; unwatch?: () => void; delivered?: true };
type ResetTab = { owner: Reservation; cancellation: AbortController };
type ReopenTab = { browserId: string; url: string; hold: ResetTab };
type Entry<Page, Screen extends StandaloneProfilePage> = {
  browser: StandaloneBrowserDriver<Page, Screen>;
  tabs: Map<string, Tab<Screen>>;
  closing?: boolean;
  exitFlight?: Promise<void>;
};
type OpenTab = { browserId: string; partition: string; url?: string; popup?: string; signal: AbortSignal };
const PROFILE_TAB = 'profile-data:';
const EXIT_TIMEOUT_MS = 15_000;

/** One Chrome process per existing profile. A directory cannot reopen while its old process is closing. */
export class StandaloneBrowserPool<Page extends StandalonePoolPage, Screen extends StandaloneProfilePage> {
  private readonly profiles = new Map<string, Entry<Page, Screen>>();
  // The queue can reserve a future generation while a failed close still leaves the old page alive.
  private readonly partitionsByTab = new Map<string, Reservation>();
  private readonly liveByTab = new Map<string, Reservation>();
  private readonly resetByTab = new Map<string, ResetTab>();
  private readonly pending = new Map<string, Promise<unknown>>();
  private readonly shutdown = new AbortController();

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
    this.registerTab(browserId, partition).explicit = true;
  }

  private registerTab(browserId: string, partition: string): Reservation {
    if (!browserId.trim() || browserId.length > 256 || browserId.startsWith(PROFILE_TAB) || !isBrowserPartition(partition)) {
      throw new Error('Invalid standalone browser tab');
    }
    if (this.shutdown.signal.aborted) throw new Error('The standalone browser pool is closed');
    const live = this.liveByTab.get(browserId);
    const reset = this.resetByTab.get(browserId);
    if ((live && live.partition !== partition) || (reset && reset.owner.partition !== partition)) {
      throw new Error('The browser tab belongs to another profile');
    }
    const previous = this.partitionsByTab.get(browserId);
    if (previous) {
      if (previous.partition !== partition) throw new Error('The browser tab belongs to another profile');
      if (!previous.retiring) return previous;
    }
    const registration = !previous && reset && !reset.cancellation.signal.aborted ? reset.owner : undefined;
    const reservation = registration ?? { partition, opens: 0, closes: 0 };
    this.partitionsByTab.set(browserId, reservation);
    return reservation;
  }

  async pageFor(input: OpenTab): Promise<Page> {
    input.signal.throwIfAborted();
    const { browserId, partition } = input;
    const registration = this.registerTab(browserId, partition);
    registration.opens++;
    return this.serial(partition, async () => {
      try {
        this.assertQueuedOwner(browserId, registration);
        return await this.open(input, registration);
      }
      catch (error) {
        const tab = this.profiles.get(partition)?.tabs.get(browserId);
        if (registration.opens === 1 && !registration.explicit && tab?.owner !== registration) {
          this.release(browserId, registration);
        }
        throw error;
      } finally { registration.opens--; }
    });
  }

  private assertQueuedOwner(browserId: string, registration: Reservation): void {
    const queued = this.partitionsByTab.get(browserId);
    const live = this.liveByTab.get(browserId);
    if (registration.retired || queued?.partition !== registration.partition ||
        (live && live.partition !== registration.partition)) {
      throw new Error('The browser tab belongs to another profile');
    }
  }

  async existingPage(browserId: string): Promise<Screen | null> {
    const registration = this.liveByTab.get(browserId);
    const entry = registration && this.profiles.get(registration.partition);
    return !entry?.closing && entry?.tabs.get(browserId)?.delivered ? entry.browser.existingPage(browserId) : null;
  }

  async closeTab(browserId: string): Promise<void> {
    const queued = this.partitionsByTab.get(browserId);
    const live = this.liveByTab.get(browserId);
    const reset = this.resetByTab.get(browserId);
    reset?.cancellation.abort();
    const registration = queued?.opens ? queued : live ?? queued ?? reset?.owner;
    if (!registration) return;
    registration.retiring = true;
    if (queued) queued.retiring = true;
    registration.closes++;
    try {
      await this.serial(registration.partition, async () => {
        const current = this.liveByTab.get(browserId) ?? this.partitionsByTab.get(browserId);
        if (registration.retired || current?.partition !== registration.partition) return;
        const active = this.liveByTab.get(browserId);
        if (active && active !== registration) return;
        await this.closePage(registration.partition, browserId);
        registration.retired = true;
        this.release(browserId, registration);
        if (queued && queued !== registration) this.release(browserId, queued);
      });
    } finally { registration.closes--; }
  }

  private release(browserId: string, registration: Reservation): void {
    if (this.partitionsByTab.get(browserId) === registration) this.partitionsByTab.delete(browserId);
  }

  /** Run `operation` on this profile's Chrome in turn with its tabs; a profile that is not running is started for it. */
  async withProfileHost(partition: string, operation: (command: StandaloneHostCommand) => Promise<void>): Promise<void> {
    this.directoryFor(partition);
    await this.serial(partition, () => this.withHost(partition, operation));
  }

  /**
   * Like `withProfileHost`, but only opening and closing its temporary page wait in turn with the tabs: `operation` runs
   * between, so a long wait in it (standalone-cookie-key.ts waits for the person at the keychain dialog) holds up no tab.
   * The temporary page keeps the profile's Chrome running meanwhile, so the operation sees one process from start to end.
   */
  async holdProfileHost(partition: string, operation: (command: StandaloneHostCommand) => Promise<void>): Promise<void> {
    this.directoryFor(partition);
    await this.runHost(partition, operation, work => this.serial(partition, work));
  }

  /** Close the real tabs and process, mutate the idle profile, then reopen tabs at their previous URLs. */
  async resetProfile(partition: string, clean: (withHost: ProfileHost) => Promise<void>): Promise<void> {
    this.directoryFor(partition);
    await this.serial(partition, async () => {
      if (this.shutdown.signal.aborted) throw new Error('The standalone browser pool is closed');
      const entry = this.profiles.get(partition);
      const reopen: ReopenTab[] = [];
      const holds = new Map<string, ResetTab>();
      const errors = [];
      try {
        try {
          if (entry?.closing) await this.stopProfile(partition, entry);
          if (entry && !entry.closing) {
            await this.reapUndelivered(partition, entry);
            if (!entry.closing) await this.closeForReset(partition, entry, reopen, holds);
          }
          await clean(operation => this.withHost(partition, operation));
        } catch (error) { errors.push(error); }
        for (const tab of reopen) {
          try { await this.restoreTab(tab); } catch (error) { errors.push(error); }
        }
        throwErrors(errors, 'The profile could not be cleared and reopened');
      } finally {
        for (const [browserId, hold] of holds) {
          if (this.resetByTab.get(browserId) === hold) this.resetByTab.delete(browserId);
        }
      }
    });
  }

  private async reapUndelivered(partition: string, entry: Entry<Page, Screen>): Promise<void> {
    for (const [browserId, tab] of entry.tabs) {
      if (tab.delivered) continue;
      // Keep ownership on failure. In particular, do not query page readiness for a target without an ID.
      await this.closePage(partition, browserId);
      const owner = tab.owner;
      // The reservation can have been reused after the old target was created.
      if (owner && !owner.opens && !owner.explicit && !owner.closes) this.release(browserId, owner);
    }
  }

  private async closeForReset(
    partition: string, entry: Entry<Page, Screen>, reopen: ReopenTab[], holds: Map<string, ResetTab>,
  ): Promise<void> {
    for (const [browserId, tab] of entry.tabs) {
      if (!tab.owner) throw new Error('The previous browser page owner is unavailable');
      const hold = { owner: tab.owner, cancellation: new AbortController() };
      if (tab.owner.closes) hold.cancellation.abort();
      holds.set(browserId, hold);
      this.resetByTab.set(browserId, hold);
    }
    const snapshot = await Promise.all(Array.from(entry.tabs, async ([browserId, tab]) => {
      const screen = await entry.browser.existingPage(browserId);
      const url = screen?.state().url || tab.url;
      if (!url) throw new Error('The previous browser page URL is unavailable');
      return { browserId, url, hold: holds.get(browserId)! };
    }));
    for (const tab of snapshot) {
      try { await this.closePage(partition, tab.browserId); }
      finally { if (!entry.tabs.has(tab.browserId)) reopen.push(tab); }
    }
  }

  private async restoreTab({ browserId, url, hold }: ReopenTab): Promise<void> {
    const queued = this.partitionsByTab.get(browserId);
    const { owner, cancellation } = hold;
    if (this.resetByTab.get(browserId) !== hold || (queued && queued !== owner) || cancellation.signal.aborted) return;
    const signal = anySignal([cancellation.signal, AbortSignal.timeout(30_000)]);
    try { await this.open({ browserId, url, partition: owner.partition, signal }, owner); }
    catch (error) {
      if (error !== cancellation.signal.reason || !cancellation.signal.aborted) throw error;
    }
  }

  async dispose(): Promise<void> {
    this.shutdown.abort(new Error('The standalone browser pool is closed'));
    // A stuck open or a failure in one driver must not delay cleanup of other profiles.
    const results = await Promise.allSettled(Array.from(this.profiles, ([partition, entry]) => this.stopProfile(partition, entry)));
    this.pending.clear();
    this.partitionsByTab.clear();
    throwErrors(results.flatMap(result => result.status === 'rejected' ? [result.reason] : []), 'Some standalone browsers did not exit');
  }

  private async open(input: OpenTab, owner?: Reservation): Promise<Page> {
    const signal = anySignal([input.signal, this.shutdown.signal]);
    signal.throwIfAborted();
    let entry = this.profiles.get(input.partition);
    if (entry?.closing) {
      await this.stopProfile(input.partition, entry);
      entry = this.profiles.get(input.partition);
    }
    const oldTab = entry?.tabs.get(input.browserId);
    if (oldTab && oldTab.owner !== owner) {
      await this.closePage(input.partition, input.browserId);
      entry = this.profiles.get(input.partition);
    }
    signal.throwIfAborted();
    let started = false;
    if (!entry) {
      const installation = await this.options.installation();
      signal.throwIfAborted();
      if (!installation) throw new Error('The standalone browser is not installed');
      entry = { browser: this.options.create({ ...installation, profile: this.directoryFor(input.partition) }), tabs: new Map() };
      this.profiles.set(input.partition, entry);
      started = true;
    }
    const previous = entry.tabs.get(input.browserId);
    const tab: Tab<Screen> = previous ?? { url: input.url, owner };
    entry.tabs.set(input.browserId, tab);
    if (owner) this.liveByTab.set(input.browserId, owner);
    try {
      // The tab is already listed, so the preparation's temporary page closing keeps this process for it.
      if (started && this.options.prepareProfile && !input.browserId.startsWith(PROFILE_TAB)) {
        await this.options.prepareProfile({
          partition: input.partition, browserId: input.browserId, directory: this.directoryFor(input.partition),
          withHost: operation => this.withHost(input.partition, operation),
        });
        signal.throwIfAborted();
      }
      const page = await entry.browser.pageFor(input.browserId, input.url, signal, input.popup);
      signal.throwIfAborted();
      if (!input.browserId.startsWith(PROFILE_TAB)) await this.watchLocation(entry.browser, input.browserId, tab, signal);
      signal.throwIfAborted();
      if (owner) tab.delivered = true;
      return page;
    } catch (error) {
      if (!previous && !this.shutdown.signal.aborted) await this.closePage(input.partition, input.browserId);
      throw error;
    }
  }

  private async watchLocation(
    browser: StandaloneBrowserDriver<Page, Screen>, browserId: string, tab: Tab<Screen>, signal: AbortSignal,
  ): Promise<void> {
    const screen = await browser.existingPage(browserId);
    signal.throwIfAborted();
    if (!screen || screen === tab.screen) return;
    tab.unwatch?.();
    tab.screen = screen;
    const remember = () => { const { url } = screen.state(); if (url) tab.url = url; };
    remember();
    screen.on?.('state', remember);
    tab.unwatch = () => { screen.off?.('state', remember); };
  }

  private async withHost(partition: string, operation: (command: StandaloneHostCommand) => Promise<void>): Promise<void> {
    await this.runHost(partition, operation, work => work());
  }

  /**
   * The one lifecycle of a temporary page: open it on this profile's Chrome (started for it when idle), run `operation`
   * through its command connection, close it (the process stops with it when no tab is left). `inTurn` runs the opening
   * and the closing: directly when the caller already holds the profile's queue, in the queue for `holdProfileHost`.
   */
  private async runHost(
    partition: string, operation: (command: StandaloneHostCommand) => Promise<void>, inTurn: <T>(work: () => Promise<T>) => Promise<T>,
  ): Promise<void> {
    const id = PROFILE_TAB + randomUUID();
    const errors = [];
    let interrupted = false;
    try {
      const page = await inTurn(() => this.open({ browserId: id, partition, signal: AbortSignal.timeout(30_000) }));
      if (!page.hostCommand) throw new Error('The standalone browser host connection is unavailable');
      const hostCommand = page.hostCommand.bind(page);
      await operation(async (method, params = {}, signal) => {
        try { return await hostCommand(method, params, signal); }
        finally { interrupted ||= signal?.aborted === true; }
      });
    } catch (error) { errors.push(error); }
    await inTurn(async () => {
      try {
        const entry = this.profiles.get(partition);
        // @@@shared-host-process - a dead host reply may leave the pipe unable to confirm the temporary page closing. A
        // process only this operation uses is stopped instead (its exit is confirmed). One that tabs share stays for them,
        // the person's or the one being opened (a profile's preparation): only the operation fails, and the page goes with
        // that process.
        if (interrupted && entry?.tabs.has(id)) await this.endHostTab(partition, entry, id);
        else await this.closePage(partition, id);
      } catch (error) {
        errors.push(error);
        const entry = this.profiles.get(partition);
        if (entry && !entry.closing && entry.tabs.has(id)) {
          try { await this.endHostTab(partition, entry, id); } catch (failure) { errors.push(failure); }
        }
      }
    });
    throwErrors(errors, 'The temporary profile operation did not finish');
  }

  private async endHostTab(partition: string, entry: Entry<Page, Screen>, id: string): Promise<void> {
    if ([...entry.tabs.keys()].every(browserId => browserId === id)) return this.stopProfile(partition, entry);
    const tab = entry.tabs.get(id);
    if (tab) this.forgetTab(entry, id, tab);
    void entry.browser.closeSession(id).catch(() => undefined);
  }

    private async closePage(partition: string, browserId: string): Promise<void> {
    const entry = this.profiles.get(partition);
    if (!entry) return;
    if (entry.closing) return this.stopProfile(partition, entry);
    const tab = entry.tabs.get(browserId);
    if (!tab) return;
    await entry.browser.closeSession(browserId);
    this.forgetTab(entry, browserId, tab);
    if (!entry.tabs.size && this.profiles.get(partition) === entry) await this.stopProfile(partition, entry);
  }

  private forgetTab(entry: Entry<Page, Screen>, browserId: string, tab: Tab<Screen>): void {
    tab.unwatch?.();
    entry.tabs.delete(browserId);
    if (tab.owner && this.liveByTab.get(browserId) === tab.owner) this.liveByTab.delete(browserId);
  }

  private async stopProfile(partition: string, entry: Entry<Page, Screen>): Promise<void> {
    entry.closing = true;
    entry.exitFlight ??= Promise.resolve().then(() => entry.browser.dispose()).then(() => {
      for (const [browserId, tab] of entry.tabs) this.forgetTab(entry, browserId, tab);
      if (this.profiles.get(partition) === entry) this.profiles.delete(partition);
    }).finally(() => { entry.exitFlight = undefined; });
    const exit = entry.exitFlight;
    await waitForExit(exit);
  }

  private async serial<T>(partition: string, work: () => Promise<T>): Promise<T> {
    const current = (this.pending.get(partition) ?? Promise.resolve()).then(work, work);
    this.pending.set(partition, current);
    try { return await current; } finally {
      if (this.pending.get(partition) === current) this.pending.delete(partition);
    }
  }
}

function throwErrors(errors: readonly unknown[], message: string): void {
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, message);
}

async function waitForExit(exit: Promise<void>): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([exit, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('The standalone browser has not exited')), EXIT_TIMEOUT_MS);
      timeout.unref();
    })]);
  } finally { clearTimeout(timeout); }
}
