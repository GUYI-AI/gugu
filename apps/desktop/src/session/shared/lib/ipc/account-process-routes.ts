// @@@account-process-routes — with accounts in their own processes (GUGU_ACCOUNT_PROCESS_MODE=1) the account's process is
// this computer's session host, reached over the local link as any other machine; the window answers only what belongs
// to the screen in front of the person (dialogs, shell, clipboard, its windows, web views, port forwards, previews it
// serves). This is the one table that says which side answers a request the page pins to this computer: the renderer
// routes by it (account-process-host-bridge.ts) and the window registers exactly its `window` rows (window-host-boot.ts).
// The same table is the page's list of what never leaves this computer for another machine (machine-routing.ts), and
// what another computer is refused here (device-session-host.ts `remoteInvokePolicy`).
import { MACHINE_SHELL_CHANNELS } from './machine-shell-channels';
export type ChannelSide = 'window' | 'account';

const W = 'window' as const;
const A = 'account' as const;

export type RoutedNamespace = 'app' | 'browser' | 'remotePorts' | 'extensions' | 'resourceMonitor' | 'viewState';
export type NamespaceRoutes = { readonly [Namespace in RoutedNamespace]: Readonly<Record<string, ChannelSide>> };

/**
 * Every procedure of the namespaces the page keeps on this computer, each with the side that answers it. The window
 * checks it against the session host's router when it compiles (window-host-boot.ts): a procedure with no row does not.
 */
export const NAMESPACE_ROUTES = {
  app: {
    openExternal: W, openFileAccessSettings: W, openPath: W, showItemInFolder: W, readUserImageDataUrl: W,
    clipboardWriteText: W, showTerminalContextMenu: W, quit: W, openIn: W, fileHandlers: W, openFileWith: W,
    checkInstalledApps: W, listInstalledFonts: W, openSelectDirectoryDialog: W, askSavePath: W, saveTextFile: W,
    minimizeWindow: W, toggleMaximizeWindow: W, closeWindow: W, isWindowMaximized: W, getAppVersion: W,
    getHomeDirectory: W, getElectronVersion: W, getPlatform: W,
    // The folder an agent's task works in when none was picked: the account's.
    getSessionHomeDir: A,
    ensureWorkFolder: A,
    prepareExample: A,
    // The menu uses the account's terminal setting and last choice. Launching the program stays in the window.
    openInMenu: A, rememberOpenIn: A,
  },
  browser: {
    agentState: W, closeAgentBadgeLayers: W, registerSession: W, unregisterSession: W, mountPage: W, ensureAgentPage: W,
    layoutPage: W, releasePage: W, navigatePage: W, pageCommand: W, setPageZoom: W, measurePage: W, snapshotPage: W,
    inspectAnnotation: W, setAnnotationBrowsing: W, watchTaskPage: W, sendTaskPage: W, controlTaskPage: W,
    unwatchTaskPage: W, focusHost: W, setActiveBrowser: W, getActiveBrowser: W, defaultBrowser: W,
    importDefaultBrowserCookies: W, importStatus: W, cancelImport: W, openDevTools: W, captureScreenshot: W, clearData: W, clearProfileStorage: W,
    clearBrowsingData: W,
  },
  remotePorts: {
    open: W, release: W, answerPrompt: W, list: W, stop: W, forget: W, detect: W, bindBrowser: W, unbindBrowser: W, status: W,
  },
  // The App pages the window draws are bound, laid out and spoken to here; the Apps themselves (installed under the
  // account's directory), their data, settings, market and links are the account's.
  extensions: {
    bindSurface: W, retargetSurface: W, invokeCommand: W, reportLayout: W, setAppState: W, setPickedDevices: W,
    programNotifiedElsewhere: W, downloadWorkingCopyFile: W, saveFile: W, captureWidget: W,
    liveWindowSources: A, observeLiveWindowSources: A, unobserveLiveWindowSources: A, watchLiveWindow: A,
    sendLiveWindow: A, unwatchLiveWindow: A,
    variants: A, switchVariant: A, openLink: A, resourceLink: A, list: A, activate: A, appInChat: A, groupFileOpener: A,
    sessionFilePlace: A, readChatFolderText: A, groupWorkspaceChanged: A, groupMountsChanged: A, devicesOnlineChanged: A,
    accountRevisionsSkipped: A, openWithDefaults: A, setOpenWithDefault: A, chatMembersChanged: A,
    market: A, marketRefresh: A, marketEntry: A, marketHistory: A, marketRead: A, marketListing: A, marketUpdates: A, marketExperts: A, marketExpert: A,
    marketOffers: A, refreshAppPolicy: A, retryFirstRun: A, installFromMarket: A, packInstalled: A, exportInstalled: A, installFromFolder: A,
    conversationUnreadBindings: A, appCredentials: A, setAppCredential: A, saveAppCredential: A,
    unreadBindingChoices: A, setUnreadBinding: A, appGiven: A, changeAppPlaces: A, installAttachment: A,
    setPermissionGranted: A, setDock: A, setTabHidden: A, appData: A, clearAppData: A, agentSkills: A, setEnabled: A,
    setAutoUpdate: A, quit: A, setDisclosure: A, openSettings: A, settings: A, setSettings: A, agentStatus: A,
    agentTools: A, revoked: A, uninstall: A,
  },
  // Its history and settings are in the account's database and the terminals it samples run in the account's process;
  // a capture and a deep sample are recorded in the window.
  resourceMonitor: {
    history: A, point: A, clearHistory: A, exportHistory: A, getSnapshot: A, setOpen: A, deepSample: W, capture: W,
  },
  // The layout memory is the account's (owner msg 6bbebd72).
  viewState: { save: A, restoreNavigation: A, getAll: A, getForRestore: A, del: A, reset: A },
} as const satisfies NamespaceRoutes;

/**
 * Requests of the session host's own namespaces that carry a project or session id yet belong to this computer:
 *  · the `gugu-preview://` registry is in the main process of the computer showing the page (another machine's pages
 *    are fetched piece by piece and drawn here, preview-protocol.ts), so the window answers it;
 *  · a streamed read of another machine's file (`readStreamed`, `streamsFrom`): this computer's main process fetches it
 *    over that machine's device link, so the window answers it;
 *  · a picture pasted into a terminal is read from the clipboard, which only the window has;
 *  · which sessions are on screen is told to this computer's own idle reclamation (sessions-on-screen.ts), which runs
 *    where the sessions do: the account's process.
 */
export const CHANNEL_ROUTES: Readonly<Record<string, ChannelSide>> = {
  'workspace.files.createDocumentPreview': W,
  'workspace.files.createPagePreview': W,
  'workspace.files.createChatFolderPreview': W,
  'workspace.files.createLocalPreview': W,
  'workspace.files.createRemotePreview': W,
  'workspace.files.setPreviewDocument': W,
  'workspace.files.previewAssetsChanged': W,
  'workspace.files.releasePreview': W,
  'workspace.files.readStreamed': W,
  'workspace.files.streamsFrom': W,
  'pty.persistClipboardImage': W,
  'sessions.reportSessionsOnScreen': A,
};

/** A shell port's name has a colon before any dot; the session host's own procedures are `<namespace>.<procedure>`. */
function shellPort(channel: string): boolean {
  const colon = channel.indexOf(':');
  return colon >= 0 && (channel.indexOf('.') < 0 || colon < channel.indexOf('.'));
}

/**
 * The side that answers a request. A shell port is the window's, but those that speak for the machine holding the
 * sessions (machine-shell-channels.ts). A namespace in the table with no row for the procedure is an error, never a
 * guess; any other namespace is the session host's own, so the account's process answers it.
 */
export function channelSide(channel: string): ChannelSide {
  if (MACHINE_SHELL_CHANNELS.has(channel)) return A;
  if (shellPort(channel)) return W;
  const exact = CHANNEL_ROUTES[channel];
  if (exact) return exact;
  const dot = channel.indexOf('.');
  const namespace = dot < 0 ? channel : channel.slice(0, dot);
  if (!Object.hasOwn(NAMESPACE_ROUTES, namespace)) return A;
  const routes: Readonly<Record<string, ChannelSide>> = NAMESPACE_ROUTES[namespace as RoutedNamespace];
  const side = dot < 0 ? undefined : routes[channel.slice(dot + 1)];
  if (!side) throw new Error(`No route for ${channel}: add it to account-process-routes.ts`);
  return side;
}

/** The requests the window answers itself, by their full channel. */
export function windowChannels(namespaces: NamespaceRoutes): string[] {
  const channels: string[] = [];
  for (const [namespace, routes] of Object.entries(namespaces)) {
    for (const [procedure, side] of Object.entries(routes)) if (side === W) channels.push(`${namespace}.${procedure}`);
  }
  for (const [channel, side] of Object.entries(CHANNEL_ROUTES)) if (side === W) channels.push(channel);
  return channels;
}
