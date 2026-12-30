import { DISPATCH_GONE } from '@shared/extensions/app-dispatch-core';
import { coded, guguError, type GuguHost } from './host';
import { createModalApi } from './modal';
import { projectionSources } from './projection-source';
import { mountProjection } from './projection-view';
import { taskPagesApi, mountTaskPage } from './session-app-pages';
import { appSurfacesApi } from './app-surfaces';

/*
 * The members of `gugu` (create-gugu.ts) beyond `files`, area by area. Each part puts its members on a record of its own,
 * in the order `gugu` lists them, and `createGugu` assigns them onto `gugu` in turn: no part reads `gugu`.
 */

type RawHost = GuguHost & Record<string, unknown>;

/**
 * #1928 (43) `gugu.bindings.schedules` / `controlSchedule` / `onSchedulesChanged(name, fn)`, where the host has them (a
 * page, `chat:schedules`). `onSchedulesChanged` keeps one host watch per binding name however many handlers, as `cloud.on`
 * does per topic; a watch the host refuses is reported as the App's error — the call returns the unsubscribe.
 */
function boundSchedules(raw: GuguHost): Record<string, unknown> {
  const { schedules, watchSchedules, controlSchedule } = raw.bindings ?? {};
  const heard = raw.onSchedulesChanged;
  const listeners = new Map<string, Set<(change: { name: string }) => void>>();
  let hearing: (() => void) | null = null;
  const onSchedulesChanged = watchSchedules && heard ? (name: unknown, handler: (change: { name: string }) => void): (() => void) => {
    if (typeof name !== 'string' || !name) throw guguError('invalid', 'bindings.onSchedulesChanged(name, fn) names a binding');
    if (typeof handler !== 'function') throw guguError('invalid', 'bindings.onSchedulesChanged(name, fn) takes a function');
    hearing ??= heard((binding) => {
      for (const fn of listeners.get(binding) ?? []) fn({ name: binding });
    });
    let handlers = listeners.get(name);
    if (!handlers) {
      handlers = new Set();
      listeners.set(name, handlers);
      watchSchedules(name, true).catch((error: unknown) => {
        void raw.reportError(`gugu.bindings.onSchedulesChanged(${name}): ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
      });
    }
    handlers.add(handler);
    return () => {
      const current = listeners.get(name);
      if (!current?.delete(handler) || current.size > 0) return;
      listeners.delete(name);
      void watchSchedules(name, false).catch(() => undefined);
    };
  } : undefined;
  return {
    ...(schedules ? { schedules: coded(schedules) } : {}),
    ...(controlSchedule ? { controlSchedule: coded(controlSchedule) } : {}),
    ...(onSchedulesChanged ? { onSchedulesChanged } : {}),
  };
}

/** `gugu.navigation`, where the host has `navigationGo`. */
export function navigationPart(raw: RawHost): Record<string, unknown> {
  const api: Record<string, unknown> = {};
  if (raw.navigationGo) api.navigation = Object.freeze({
    go: (delta: unknown): Promise<boolean> => {
      if (delta !== -1 && delta !== 1) return Promise.reject(guguError('invalid', 'Navigation delta must be -1 or 1'));
      return coded(raw.navigationGo!)({ delta });
    },
    // @@@back-step - while held, the host's Back (the phone's back key / edge swipe) is the page's own step (a folder up), not
    // leaving the page. Resolves to the release; a host with no Back of its own (a desktop tab) resolves, never calls it.
    ...(raw.navigationClaimBack && raw.onBack ? {
      onBack: async (handler: unknown): Promise<() => Promise<void>> => {
        if (typeof handler !== 'function') throw guguError('invalid', 'gugu.navigation.onBack takes a function');
        const off = raw.onBack!(() => handler());
        try { await coded(raw.navigationClaimBack!)(true); }
        catch (error) { off(); throw error; }
        return async () => { off(); await coded(raw.navigationClaimBack!)(false); };
      },
    } : {}),
  });
  return api;
}

/** `gugu.pages`, `surfaces`, `projection` and `modal`: what the host has of each, as a page's or a program's. */
export function viewsPart(host: GuguHost, raw: RawHost, selectionKey: (event: KeyboardEvent) => void): Record<string, unknown> {
  const api: Record<string, unknown> = {};
  if (host.program && host.pages && host.onTaskPage) api.pages = taskPagesApi(host);
  else if (host.pages) api.pages = Object.freeze({ mount: (element: HTMLElement, id: string, options?: Parameters<typeof mountTaskPage>[3]) => mountTaskPage(host, element, id, options) });
  if (host.surfaces) api.surfaces = appSurfacesApi(host, !!host.program);
  if (host.program && host.projection && host.onProjectionSource) api.projection = projectionSources(host);
  else if (host.projection && host.onProjection) api.projection = {
    mount: (element: HTMLElement, id: string, options?: Parameters<typeof mountProjection>[3]) => mountProjection(host, element, id, options),
  };
  if (raw.modal) api.modal = createModalApi(raw, selectionKey);
  return api;
}

/** `gugu.dispatch`, and the calls it replaced. */
export function dispatchPart(raw: RawHost): Record<string, unknown> {
  const api: Record<string, unknown> = {};
  // `gugu.dispatch(text, { …, images })` (G3): Blobs become bytes here, the one shape every host carries.
  if (typeof raw.dispatch === 'function') {
    const dispatch = raw.dispatch as (text: unknown, options?: Record<string, unknown>) => Promise<unknown>;
    api.dispatch = coded(async (text: unknown, options?: Record<string, unknown>) => {
      const images = options?.images;
      if (images === undefined) return dispatch(text, options);
      if (!Array.isArray(images)) throw guguError('invalid', 'gugu.dispatch(text, { images }) takes a list of Blobs or Files');
      const carried = await Promise.all(
        images.map(async (image: unknown) => {
          if (!(image instanceof Blob)) throw guguError('invalid', 'gugu.dispatch(text, { images }) takes a list of Blobs or Files');
          const name = (image as Blob & { name?: unknown }).name;
          return { name: typeof name === 'string' ? name : '', type: image.type, bytes: await image.arrayBuffer() };
        }),
      );
      return dispatch(text, { ...options, images: carried });
    });
  }
  // The calls of before 15 say where they went, instead of being simply missing: an App written for 14 is told what to call.
  for (const [gone, why] of Object.entries(DISPATCH_GONE)) api[gone] = () => Promise.reject(guguError('invalid', why));
  return api;
}

/** `gugu.clipboard`, `bindings`, `messages`, `chats`, `prompts`, `credentials` and `sessions`: the host's own, coded. */
export function readersPart(raw: RawHost): Record<string, unknown> {
  const api: Record<string, unknown> = {};
  // Called straight through, not deferred: the preload checks the person's gesture on this very call.
  if (raw.clipboard) api.clipboard = Object.freeze({ writeText: coded(raw.clipboard.writeText) });
  if (raw.bindings) {
    const { get, list, read } = raw.bindings;
    api.bindings = Object.freeze({
      get: coded(get), ...(list ? { list: coded(list) } : {}), ...(read ? { read: coded(read) } : {}),
      ...boundSchedules(raw),
    });
  }
  // `gugu.messages` (`chat:read`): a chat's timeline or thread, and the messages holding a text or naming a file.
  if (raw.messages) api.messages = Object.freeze({ history: coded(raw.messages.history), search: coded(raw.messages.search) });
  // `gugu.chats` (`chat:read`): the chats whoever reads is in, and who is in one.
  if (raw.chats) api.chats = Object.freeze({ list: coded(raw.chats.list), members: coded(raw.chats.members) });
  // `gugu.prompts` (34, `prompts`): the person's own prompts.
  if (raw.prompts) api.prompts = Object.freeze({ list: coded(raw.prompts.list), save: coded(raw.prompts.save), delete: coded(raw.prompts.delete) });
  // `gugu.credentials` (61): a computer's pages; a phone and a program have none.
  if (raw.credentials) api.credentials = Object.freeze({ read: coded(raw.credentials.read), write: coded(raw.credentials.write),
    ...(raw.credentials.choose ? { choose: coded(raw.credentials.choose) } : {}) });
  if (raw.sessions) api.sessions = Object.freeze({ index: coded(raw.sessions.index), read: coded(raw.sessions.read) });
  return api;
}

/** `gugu.cloud`, where the host has it; `host` is the one whose `reportError` is coded. */
export function cloudPart(raw: RawHost, host: GuguHost): Record<string, unknown> {
  const api: Record<string, unknown> = {};
  // `gugu.cloud` (31): `on(topic, event, fn)` is a page's: one subscription per topic and event with the host, however many
  // handlers, as `files.onChanged` watches a place; one the host refuses is reported as the App's error.
  if (raw.cloud) {
    const cloud = raw.cloud;
    const write = cloud.write ?? cloud.programWrite;
    const on = cloud.subscribe && cloud.unsubscribe && raw.onCloudHeard
      ? createCloudListener(host, cloud, raw)
      : undefined;
    api.cloud = Object.freeze({
      read: coded(cloud.read),
      ...(write ? { write: coded(write) } : {}),
      ...(on ? { on } : {}),
    });
  }
  return api;
}

/**
 * `gugu.account` (91), where the host has it. `watch(key, fn)` keeps one host watch per key however many handlers; a
 * handler that joins later is given the value already heard. A watch the host refuses is reported as the App's error.
 */
export function accountPart(raw: RawHost, host: GuguHost): Record<string, unknown> {
  const { account, onAccountValue } = raw;
  if (!account || !onAccountValue) return {};
  type Watched = { handlers: Set<(value: unknown) => void>; last?: { value: unknown } };
  const watched = new Map<string, Watched>();
  let hearing: (() => void) | null = null;
  const watch = (key: unknown, handler: (value: unknown) => void): (() => void) => {
    if (typeof key !== 'string' || !key) throw guguError('invalid', 'account.watch(key, fn) names a key');
    if (typeof handler !== 'function') throw guguError('invalid', 'account.watch(key, fn) takes a function');
    hearing ??= onAccountValue((heardKey, value) => {
      const entry = watched.get(heardKey);
      if (!entry) return;
      entry.last = { value };
      for (const fn of entry.handlers) fn(value);
    });
    let entry = watched.get(key);
    if (!entry) {
      const mine: Watched = entry = { handlers: new Set([handler]) };
      watched.set(key, mine);
      coded(account.watch)(key, true).catch((error: unknown) => {
        if (watched.get(key) === mine) watched.delete(key);
        void host.reportError(`gugu.account.watch(${key}): ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
      });
    } else {
      const mine = entry;
      mine.handlers.add(handler);
      const last = mine.last;
      // Not told twice: a change heard before this runs has already told it.
      if (last) queueMicrotask(() => { if (mine.handlers.has(handler) && mine.last === last) handler(last.value); });
    }
    return () => {
      const current = watched.get(key);
      if (!current?.handlers.delete(handler) || current.handlers.size > 0) return;
      watched.delete(key);
      void account.watch(key, false).catch(() => undefined);
    };
  };
  return { account: Object.freeze({ get: coded(account.get), set: coded(account.set), watch }) };
}

function createCloudListener(
  host: GuguHost,
  cloud: NonNullable<GuguHost['cloud']>,
  raw: RawHost,
) {
  type Heard = { subscribed: true } | { payload: Record<string, unknown> };
  const { subscribe, unsubscribe } = cloud as Required<typeof cloud>;
  const onCloudHeard = raw.onCloudHeard!;
  const listeners = new Map<string, Set<(heard: Heard) => void>>();
  const keyOf = (topic: string, event: string) => `${topic}\n${event}`;
  let hearing: (() => void) | null = null;
  return (topic: unknown, event: unknown, handler: (heard: Heard) => void): (() => void) => {
    if (typeof topic !== 'string' || !topic || typeof event !== 'string' || !event) throw guguError('invalid', 'cloud.on(topic, event, fn) names a topic and an event');
    if (typeof handler !== 'function') throw guguError('invalid', 'cloud.on(topic, event, fn) takes a function');
    hearing ??= onCloudHeard((heardTopic, heardEvent, heard) => {
      for (const fn of listeners.get(keyOf(heardTopic, heardEvent)) ?? []) fn(heard);
    });
    const key = keyOf(topic, event);
    let handlers = listeners.get(key);
    if (!handlers) {
      handlers = new Set();
      listeners.set(key, handlers);
      subscribe(topic, event).catch((error: unknown) => {
        void host.reportError(`gugu.cloud.on(${topic}): ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
      });
    }
    handlers.add(handler);
    return () => {
      const current = listeners.get(key);
      if (!current?.delete(handler) || current.size > 0) return;
      listeners.delete(key);
      void unsubscribe(topic, event).catch(() => undefined);
    };
  };
}
