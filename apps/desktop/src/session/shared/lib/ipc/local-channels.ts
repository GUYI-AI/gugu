// @@@local-channels — what the page asks of this computer only, and which of it belongs to the screen in front of the
// person (dialogs, shell, clipboard, its windows, web views, port forwards, previews it serves: `window`) rather than to
// this computer's sessions and settings (`host`). The page's list of what never leaves this computer for another machine
// (machine-routing.ts); another computer is refused the `window` rows here (device-session-host.ts `remoteInvokePolicy`).
export type ChannelSide = 'window' | 'host';

const W = 'window' as const;
const H = 'host' as const;

export type RoutedNamespace = 'app' | 'browser' | 'remotePorts' | 'extensions' | 'resourceMonitor' | 'viewState';
export type NamespaceRoutes = { readonly [Namespace in RoutedNamespace]: Readonly<Record<string, ChannelSide>> };

/**
 * Every procedure of the namespaces the page keeps on this computer. device-session-host.ts checks it against the
 * session host's router when it compiles: a procedure with no row does not.
 */
export const NAMESPACE_ROUTES = {
  app: {
    openExternal: W, openFileAccessSettings: W, openPath: W, showItemInFolder: W, readUserImageDataUrl: W,
    clipboardWriteText: W, showTerminalContextMenu: W, quit: W, openIn: W, fileHandlers: W, openFileWith: W,
    checkInstalledApps: W, listInstalledFonts: W, openSelectDirectoryDialog: W, saveTextFile: W,
    minimizeWindow: W, toggleMaximizeWindow: W, closeWindow: W, isWindowMaximized: W, getAppVersion: W,
    getHomeDirectory: W, getElectronVersion: W, getPlatform: W,
    getSessionHomeDir: H,
    ensureWorkFolder: H,
    prepareExample: H,
    openInMenu: H, rememberOpenIn: H,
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
  extensions: {
    bindSurface: W, retargetSurface: W, invokeCommand: W, reportLayout: W, setAppState: W, setPickedDevices: W,
    programNotifiedElsewhere: W, downloadWorkingCopyFile: W, saveFile: W, captureWidget: W,
    liveWindowSources: H, observeLiveWindowSources: H, unobserveLiveWindowSources: H, watchLiveWindow: H,
    sendLiveWindow: H, unwatchLiveWindow: H,
    variants: H, switchVariant: H, openLink: H, resourceLink: H, list: H, activate: H, appInChat: H, groupFileOpener: H,
    sessionFilePlace: H, readChatFolderText: H, groupWorkspaceChanged: H, groupMountsChanged: H, devicesOnlineChanged: H,
    accountRevisionsSkipped: H, openWithDefaults: H, setOpenWithDefault: H, chatMembersChanged: H,
    market: H, marketRefresh: H, marketEntry: H, marketHistory: H, marketRead: H, marketListing: H, marketUpdates: H,
    marketOffers: H, retryFirstRun: H, installFromMarket: H, packInstalled: H, installFromFolder: H,
    conversationUnreadBindings: H, appCredentials: H, setAppCredential: H, saveAppCredential: H,
    unreadBindingChoices: H, setUnreadBinding: H, appGiven: H, changeAppPlaces: H, installAttachment: H,
    setPermissionGranted: H, setDock: H, setTabHidden: H, appData: H, clearAppData: H, agentSkills: H, setEnabled: H,
    setAutoUpdate: H, quit: H, setDisclosure: H, openSettings: H, settings: H, setSettings: H, agentStatus: H,
    agentTools: H, revoked: H, uninstall: H,
  },
  resourceMonitor: {
    history: H, point: H, clearHistory: H, exportHistory: H, getSnapshot: H, setOpen: H, deepSample: H, capture: W,
  },
  // The layout memory is the account's (owner msg 6bbebd72).
  viewState: { save: H, restoreNavigation: H, getAll: H, getForRestore: H, del: H, reset: H },
} as const satisfies NamespaceRoutes;

/**
 * Requests of the session host's own namespaces that carry a project or session id yet belong to this computer:
 *  · the `gugu-preview://` registry is in the main process of the computer showing the page (another machine's pages
 *    are fetched piece by piece and drawn here, preview-protocol.ts);
 *  · a streamed read of another machine's file (`readStreamed`, `streamsFrom`): this computer's main process fetches it
 *    over that machine's device link;
 *  · which sessions are on screen is told to this computer's own idle reclamation (sessions-on-screen.ts).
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
  'sessions.reportSessionsOnScreen': H,
};

/** The requests that belong to the screen, by their full channel. */
export function windowChannels(namespaces: NamespaceRoutes): string[] {
  const channels: string[] = [];
  for (const [namespace, routes] of Object.entries(namespaces)) {
    for (const [procedure, side] of Object.entries(routes)) if (side === W) channels.push(`${namespace}.${procedure}`);
  }
  for (const [channel, side] of Object.entries(CHANNEL_ROUTES)) if (side === W) channels.push(channel);
  return channels;
}
