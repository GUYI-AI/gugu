import { verbFacts, type AppHost, type ExtensionHostEvent } from './bridge-protocol';

/**
 * The host half of `window.gugu` (the runtime builds the public half on top of it, `create-gugu.ts`), one row per member:
 * the verb it asks for and how its arguments travel. Every host builds its members from these rows — the desktop preload
 * over IPC, the phone's frame and an App's program over messages (`framed-host.ts`) — so a verb is packed one way only,
 * and who has it is its `BRIDGE_VERBS` row (`hosts`), never a second hand-written copy.
 * Everything here is a request: main and the phone's host decide every answer.
 */
type Pack = (...args: never[]) => unknown;
interface HostCall {
  verb: string;
  /** The positional arguments as the verb's one argument object; absent: the first argument as it is. */
  pack?: Pack;
}

const same = (args?: unknown) => args;

export const HOST_CALLS = {
  taskMessage: { verb: 'taskMessage' },
  // The same verb under the code's word for what it reaches (a session); taskMessage stays for published Apps.
  sessionMessage: { verb: 'taskMessage' },
  showTaskPages: { verb: 'showTaskPages', pack: () => ({}) },
  'surfaces.open': { verb: 'appSurfaceOpen' },
  'surfaces.screen': { verb: 'appSurfaceScreen' },
  'surfaces.update': { verb: 'appSurfaceUpdate' },
  'surfaces.close': { verb: 'appSurfaceClose' },
  'surfaces.post': { verb: 'appSurfacePost' },
  'pages.acquire': { verb: 'taskPageAcquire' },
  'pages.send': { verb: 'taskPageSend' },
  'pages.maintain': { verb: 'taskPageMaintain' },
  'pages.presentation': { verb: 'taskPagePresentation' },
  'pages.filePayloads': { verb: 'taskPageFilePayloads' },
  'pages.release': { verb: 'taskPageRelease' },
  'pages.mount': { verb: 'taskPageMount' },
  'pages.unmount': { verb: 'taskPageUnmount' },
  'projection.create': { verb: 'projectionCreate' },
  'projection.publish': { verb: 'projectionPublish' },
  'projection.present': { verb: 'projectionPresent' },
  'projection.close': { verb: 'projectionClose' },
  'projection.closed': { verb: 'projectionClosed' },
  'projection.inputResult': { verb: 'projectionInputResult' },
  'projection.watch': { verb: 'projectionWatch' },
  'projection.unwatch': { verb: 'projectionUnwatch' },
  'projection.send': { verb: 'projectionSend' },
  'modal.open': { verb: 'modalOpen' },
  'modal.close': { verb: 'modalClose', pack: (result: unknown = null) => ({ result }) },
  'modal.key': { verb: 'modalKey', pack: (key: string) => ({ key }) },
  getContext: { verb: 'getContext' },
  navigationGo: { verb: 'navigationGo' },
  navigationClaimBack: { verb: 'navigationClaimBack', pack: (claimed: boolean) => ({ claimed }) },
  showContextMenu: { verb: 'showContextMenu' },
  installOn: { verb: 'installOn' },
  /** `<gugu-device-picker>` (81) calls these: from its press, and with `own` (89) to draw the computer it holds. */
  chooseDevice: { verb: 'chooseDevice' },
  deviceCard: { verb: 'deviceCard', pack: (deviceId?: string) => (deviceId ? { device: deviceId } : {}) },
  /** `<gugu-member-picker>` (89) calls it from its press. */
  chooseMember: { verb: 'chooseMember', pack: (chat: string, memberId?: string) => ({ chat, ...(memberId ? { preselect: memberId } : {}) }) },
  /** `<gugu-agent-picker>` (87) calls these: from its press, and to draw the value it holds. */
  chooseAgent: { verb: 'chooseAgent', pack: (agentId?: string) => (agentId ? { preselect: agentId } : {}) },
  agentCard: { verb: 'agentCard', pack: (agentId: string) => ({ agentId }) },
  getAppState: { verb: 'getAppState' },
  openBrowserTab: { verb: 'openBrowserTab', pack: (url: string, options?: { external?: boolean }) => ({ url, ...(options?.external === true ? { external: true } : {}) }) },
  /** `level: 'hint'` (摩擦单 F62): a note for the App's author, recorded, no red dot. */
  reportError: { verb: 'reportError', pack: (message: string, options?: { level?: 'error' | 'hint' }) => ({ message, ...(options?.level === 'hint' ? { level: 'hint' } : {}) }) },
  /** How wide the answer is was settled at install, never at the call: no scope argument (behavior tab-extensions). */
  listAgents: { verb: 'listAgents', pack: (options?: { report?: boolean }) => options?.report === true ? { report: true } : {} },
  readAgentHistory: { verb: 'readAgentHistory', pack: (agentId: string, before?: number) => ({ agentId, ...(before === undefined ? {} : { before }) }) },
  stopAgent: { verb: 'stopAgent', pack: (agentId: string) => ({ agentId }) },
  /** `gugu.dispatch(text, options)` (15): the one way to hand something to someone; `images` arrive as bytes (create-gugu.ts). */
  dispatch: { verb: 'dispatch', pack: (text: string, options?: Record<string, unknown>) => ({ ...options, text }) },
  // A chat's messages (`chat:read`): each call names its chat, as a file call names its place.
  'bindings.get': { verb: 'bindingsGet', pack: (name: string) => ({ name }) },
  // #1927 (40, `chat:files`): the bound conversation's files, named by the binding and a path there, never by a chat.
  'bindings.list': { verb: 'bindingsList', pack: (name: string, options?: Record<string, unknown>) => ({ ...options, name }) },
  'bindings.read': { verb: 'bindingsRead', pack: (name: string, path: string) => ({ name, path }) },
  // #1928 (43, `chat:schedules` / `chat:schedules:control`): the bound agent's schedules, named by the binding, never by an agent.
  'bindings.schedules': { verb: 'bindingsSchedules', pack: (name: string) => ({ name }) },
  'bindings.watchSchedules': { verb: 'bindingsSchedulesWatch', pack: (name: string, on: boolean) => ({ name, on }) },
  'bindings.controlSchedule': { verb: 'bindingsScheduleControl', pack: (name: string, change?: Record<string, unknown>) => ({ ...change, name }) },
  'messages.history': { verb: 'messagesHistory' },
  'messages.search': { verb: 'messagesSearch' },
  // The chats whoever reads is in, and one's members (`chat:read`): `{ chat }` names it.
  'chats.list': { verb: 'chatsList', pack: () => ({}) },
  'chats.members': { verb: 'chatsMembers' },
  // `gugu.cloud.*` (31), composed in create-gugu.ts (`on` rides on subscribe + `onCloudHeard`).
  'cloud.read': { verb: 'cloudRead', pack: (name: string, args?: Record<string, unknown>) => ({ name, args }) },
  'cloud.write': { verb: 'cloudWrite', pack: (name: string, args?: Record<string, unknown>) => ({ name, args }) },
  'cloud.programWrite': { verb: 'cloudProgramWrite', pack: (name: string, args?: Record<string, unknown>) => ({ name, args }) },
  'cloud.subscribe': { verb: 'cloudSubscribe', pack: (topic: string, event: string) => ({ topic, event }) },
  'cloud.unsubscribe': { verb: 'cloudUnsubscribe', pack: (topic: string, event: string) => ({ topic, event }) },
  // API 91: the person's computers, and `gugu.account` (`watch` composed in create-gugu-parts.ts with `onAccountValue`).
  computers: { verb: 'computers', pack: () => ({}) },
  'account.get': { verb: 'accountGet', pack: (key: string) => ({ key }) },
  'account.set': { verb: 'accountSet', pack: (key: string, value: unknown) => ({ key, value }) },
  'account.watch': { verb: 'accountWatch', pack: (key: string, on: boolean) => ({ key, on }) },
  // `gugu.prompts` (34, `prompts`): the person's own prompts; a delete is shown to the person with its undo.
  'prompts.list': { verb: 'promptsList', pack: (args: Record<string, unknown> = {}) => args },
  'prompts.save': { verb: 'promptsSave' },
  'prompts.delete': { verb: 'promptsDelete', pack: (id: string) => ({ id }) },
  // `gugu.credentials` (61): a request sent by the host with the person's picked credential for that website.
  'credentials.read': { verb: 'credentialsRead', pack: (site: string, url: string, options?: { headers?: Record<string, string> }) => ({ site, url, ...(options?.headers ? { headers: options.headers } : {}) }) },
  'credentials.write': { verb: 'credentialsWrite', pack: (site: string, method: string, url: string, body?: unknown, options?: { headers?: Record<string, string> }) => ({ site, method, url, ...(body === undefined ? {} : { body }), ...(options?.headers ? { headers: options.headers } : {}) }) },
  // 64: the host's dialog to pick or save the credential the App uses on that website.
  'credentials.choose': { verb: 'credentialsChoose', pack: (site: string, options?: { hint?: string; help?: string }) => ({ site, ...options }) },
  pickAgent: { verb: 'pickAgent' },
  approveScripts: { verb: 'approveScripts', pack: (scripts: readonly { name: string; script: string }[]) => ({ scripts }) },
  runScript: { verb: 'runScript', pack: (script: string, options?: { on?: string }) => ({ script, ...options }) },
  readData: { verb: 'readData', pack: (path: string) => ({ path }) },
  writeData: { verb: 'writeData', pack: (path: string, content: string) => ({ path, content }) },
  listData: { verb: 'listData', pack: (dir = '.') => ({ path: dir }) },
  callProgram: {
    verb: 'callProgram',
    pack: (tool: string, args?: Record<string, unknown>, options?: string | { server?: string; device?: string }) => ({ name: tool, ...(args === undefined ? {} : { arguments: args }), ...(typeof options === 'string' ? { server: options } : options) }),
  },
  'sessions.index': { verb: 'sessionsIndex', pack: (options?: Record<string, unknown>) => ({ ...options }) },
  'sessions.read': { verb: 'sessionsRead' },
  notify: { verb: 'notify' },
  // #1925 (44) The host's own toast, a short line while the page is on screen and focused.
  toast: { verb: 'toast', pack: (text: string) => ({ text }) },
  // 64 A widget page's content is drawn: the host shows the page in place of its last picture.
  ready: { verb: 'ready', pack: () => ({}) },
  openLink: { verb: 'openLink', pack: (url: string) => ({ url }) },
  linkTo: { verb: 'linkTo', pack: (options: Record<string, unknown> = {}) => options },
  setTabTitle: { verb: 'setTabTitle', pack: (title: string) => ({ title }) },
  setTabBadge: { verb: 'setTabBadge', pack: (badge: number | string | null) => ({ badge }) },
  setTabDirty: { verb: 'setTabDirty', pack: (tabId: string, dirty: boolean) => ({ tabId, dirty }) },
  sendToBackground: { verb: 'sendToBackground', pack: (message: unknown) => ({ message }) },
  broadcastToViews: { verb: 'broadcastToViews', pack: (message: unknown) => ({ message }) },
  showMessage: { verb: 'showMessage', pack: (id: string) => ({ id }) },
  showSession: { verb: 'showSession', pack: (id: string, options?: { peek?: boolean; orChatWith?: string }) =>
    ({ id, ...(options?.peek === true ? { peek: true } : {}), ...(options?.orChatWith === undefined ? {} : { orChatWith: options.orChatWith }) }) },
  'clipboard.writeText': { verb: 'clipboardWriteText', pack: (text: string) => ({ text }) },
  // Every file call names where its file is (真源原则 13): its argument object travels as it is.
  'appFiles.open': { verb: 'filesOpen' },
  'appFiles.reopen': { verb: 'filesReopen' },
  'appFiles.close': { verb: 'filesClose' },
  'appFiles.list': { verb: 'filesList' },
  'appFiles.read': { verb: 'filesRead' },
  'appFiles.selectionAction': { verb: 'filesSelectionAction' },
  'appFiles.readText': { verb: 'filesReadText' },
  'appFiles.exists': { verb: 'filesExists' },
  'appFiles.draft': { verb: 'filesDraft' },
  'appFiles.writeText': { verb: 'filesWriteText' },
  'appFiles.search': { verb: 'filesSearch' },
  'appFiles.recent': { verb: 'filesRecent' },
  'appFiles.create': { verb: 'filesCreate' },
  'appFiles.viewPreferences': { verb: 'filesViewPreferences' },
  'appFiles.remove': { verb: 'filesRemove' },
  'appFiles.rename': { verb: 'filesRename' },
  'appFiles.keep': { verb: 'filesKeep' },
  'appFiles.mkdir': { verb: 'filesMkdir' },
  'appFiles.rules': { verb: 'filesRules' },
  'appFiles.setRules': { verb: 'filesSetRules' },
  'appFiles.move': { verb: 'filesMove' },
  'appFiles.writeChunk': { verb: 'filesWriteChunk' },
  'appFiles.reveal': { verb: 'filesReveal' },
  'appFiles.openInApps': { verb: 'filesOpenInApps' },
  'appFiles.openIn': { verb: 'filesOpenIn' },
  'appFiles.terminalOffer': { verb: 'filesTerminalOffer' },
  'appFiles.openTerminal': { verb: 'filesOpenTerminal' },
  'appFiles.downloadStop': { verb: 'filesDownloadStop' },
  'appFiles.watch': { verb: 'filesWatch' },
  'appFiles.replace': { verb: 'filesReplace' },
  'appFiles.canDelete': { verb: 'filesCanDelete' },
  'appFiles.copy': { verb: 'filesCopy' },
  /** Bytes the caller has, or (no `files`) the person's picker — a page's, inside a gesture. */
  'appFiles.upload': {
    verb: 'filesUpload',
    pack: (args: { place?: unknown; files?: unknown; sourceMessageIds?: unknown; folder?: unknown; readOnly?: unknown }) => ({
      place: args?.place,
      ...(Array.isArray(args?.files) ? { files: args.files } : { pick: true }),
      sourceMessageIds: args?.sourceMessageIds,
      ...(typeof args?.folder === 'string' ? { folder: args.folder } : {}),
      ...(args?.readOnly === true ? { readOnly: true } : {}),
    }),
  },
  'appFiles.openWith': { verb: 'filesOpenWith' },
  'appFiles.download': { verb: 'filesDownload' },
  'appFiles.forward': { verb: 'filesForward' },
} satisfies Record<string, HostCall>;

type Event<T extends ExtensionHostEvent['type']> = Extract<ExtensionHostEvent, { type: T }>;
interface HostEvent {
  event: ExtensionHostEvent['type'];
  /** The hosts that hear it, when not every one does — as a verb's `hosts` (`VerbFacts.hosts`). */
  hosts?: readonly AppHost[];
  /** What the handler is called with. */
  pick: (event: never) => unknown[];
}

/** The events a host hands on, one row per `on…` member: which event, and what the handler gets of it. */
export const HOST_EVENTS = {
  onSurface: { event: 'appSurface', hosts: ['program'], pick: (event: Event<'appSurface'>) => [event.event] },
  onTaskPage: { event: 'taskPage', hosts: ['program'], pick: (event: Event<'taskPage'>) => [event.event] },
  onProjection: { event: 'projection', hosts: ['page'], pick: (event: Event<'projection'>) => [event.watchId, event.packet] },
  onProjectionSource: { event: 'projectionSource', hosts: ['program'], pick: (event: Event<'projectionSource'>) => [event.event] },
  onModalFocus: { event: 'modalFocus', hosts: ['page', 'phone'], pick: (event: Event<'modalFocus'>) => [event.edge] },
  onContextChanged: { event: 'context', hosts: ['page', 'phone', 'background'], pick: (event: Event<'context'>) => [event.context] },
  /** `gugu.files.onChanged(place, fn)` rides on it; it says files moved, never who moved them. */
  onFilesChanged: { event: 'filesChanged', pick: (event: Event<'filesChanged'>) => [event.watchId, event.change] },
  /** `gugu.files.download(file, { onProgress })` rides on it. */
  onDownloadProgress: { event: 'downloadProgress', hosts: ['page'], pick: (event: Event<'downloadProgress'>) => [event.transferId, event.done, event.total] },
  onAppStateChanged: { event: 'appState', hosts: ['page', 'phone', 'background'], pick: (event: Event<'appState'>) => [event.state] },
  onAgentsChanged: { event: 'agentsChanged', hosts: ['page', 'phone', 'background'], pick: (event: Event<'agentsChanged'>) => [event.agentIds] },
  onCloudHeard: { event: 'cloudHeard', hosts: ['page', 'phone'], pick: (event: Event<'cloudHeard'>) => [event.topic, event.event, event.heard] },
  /** `gugu.bindings.onSchedulesChanged(name, fn)` rides on it (#1928): which binding's agent's schedules changed. */
  onSchedulesChanged: { event: 'schedulesChanged', hosts: ['page'], pick: (event: Event<'schedulesChanged'>) => [event.binding] },
  onAccountValue: { event: 'accountValue', hosts: ['page', 'program', 'background'], pick: (event: Event<'accountValue'>) => [event.key, event.value] },
  onProgramNotification: {
    event: 'programNotification',
    hosts: ['page', 'phone', 'background'],
    pick: (event: Event<'programNotification'>) => [{ server: event.server, method: event.method, ...(event.params === undefined ? {} : { params: event.params }) }],
  },
  onNotificationClicked: {
    event: 'notificationClicked',
    hosts: ['page', 'background'],
    pick: (event: Event<'notificationClicked'>) => [{ ...(event.tag === undefined ? {} : { tag: event.tag }), ...(event.data === undefined ? {} : { data: event.data }) }],
  },
  onLink: { event: 'link', hosts: ['page', 'phone', 'background'], pick: (event: Event<'link'>) => [{ tab: event.tab, path: event.path, query: event.query, file: event.file }] },
  onCommand: { event: 'command', hosts: ['page', 'phone'], pick: (event: Event<'command'>) => [event.commandId] },
  onBack: { event: 'back', hosts: ['page', 'phone'], pick: () => [] },
  onBackgroundMessage: { event: 'from-background', hosts: ['page'], pick: (event: Event<'from-background'>) => [event.message] },
  onViewMessage: { event: 'from-view', hosts: ['background'], pick: (event: Event<'from-view'>) => [event.message, event.from] },
} satisfies Record<string, HostEvent>;

type HostMember = keyof typeof HOST_CALLS | keyof typeof HOST_EVENTS;

/**
 * #6387 Events a page may not be listening for yet when they arrive — a link, command or banner click that opened this page
 * lands while its script is still loading: held for the first subscriber, the newest kept (a page that never subscribes
 * must not grow it forever).
 */
const HELD: ReadonlySet<ExtensionHostEvent['type']> = new Set(['link', 'command', 'notificationClicked']);
export function hostEventHub() {
  const listeners = new Map<ExtensionHostEvent['type'], Set<(event: ExtensionHostEvent) => void>>();
  const held: ExtensionHostEvent[] = [];
  return {
    deliver(event: ExtensionHostEvent) {
      const set = listeners.get(event.type);
      if (HELD.has(event.type) && !set?.size) {
        held.push(event);
        if (held.length > 20) held.shift();
        return;
      }
      for (const handler of set ?? []) handler(event);
    },
    on(type: ExtensionHostEvent['type'], handler: (event: ExtensionHostEvent) => void): () => void {
      const set = listeners.get(type) ?? new Set();
      set.add(handler);
      listeners.set(type, set);
      for (let i = 0; i < held.length; ) {
        if (held[i]!.type === type) handler(held.splice(i, 1)[0]!);
        else i += 1;
      }
      return () => set.delete(handler);
    },
  };
}

/**
 * The members a host has, built from the rows alone: a call or an event whose `hosts` has this host. A host leaves out
 * what it has not (`typeof gugu.x`), so none of them stands there refusing.
 */
export function hostMembers(
  host: AppHost,
  call: (verb: string, args: unknown) => Promise<unknown>,
  on: (type: ExtensionHostEvent['type'], handler: (event: ExtensionHostEvent) => void) => () => void,
): Record<string, unknown> {
  const members: Record<string, unknown> = {};
  const put = (member: string, value: unknown) => {
    const [head, tail] = member.split('.') as [string, string | undefined];
    if (tail === undefined) members[head] = value;
    else members[head] = { ...(members[head] as Record<string, unknown> | undefined), [tail]: value };
  };
  const has = (hosts: readonly AppHost[] | undefined) => hosts === undefined || hosts.includes(host);
  for (const [member, row] of Object.entries(HOST_CALLS) as [HostMember, HostCall][]) {
    if (!has(verbFacts(row.verb)?.hosts)) continue;
    const pack = (row.pack ?? same) as (...args: unknown[]) => unknown;
    put(member, (...args: unknown[]) => call(row.verb, pack(...args)));
  }
  for (const [member, row] of Object.entries(HOST_EVENTS) as [HostMember, HostEvent][]) {
    if (!has(row.hosts)) continue;
    const pick = row.pick as (event: ExtensionHostEvent) => unknown[];
    put(member, (handler: (...values: unknown[]) => void) => on(row.event, (event) => handler(...pick(event))));
  }
  return members;
}
