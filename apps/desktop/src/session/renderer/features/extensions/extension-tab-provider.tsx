import { observer } from 'mobx-react-lite';
import { useContext, useMemo } from 'react';
import { PaneContext, type PaneContextValue } from '@renderer/features/tabs/pane-context';
import type {
  ResolvedTab,
  TabBarItemProps,
  TabContentProps,
  TabEntry,
  TabProvider,
  TabResource,
  TabViewContext,
} from '@renderer/features/tabs/core/tab-provider';
import { createTabProvider } from '@renderer/features/tabs/core/tab-provider-registry';
import {
  GenericTabDragPreview,
  GenericTabItem,
} from '@renderer/features/tabs/tab-bar/generic-tab-item';
import { extensionTabKind, parseExtensionTabKind } from '@shared/extensions/manifest';
import type { TabHistorySnapshot } from '@shared/view-state';
import { declaredMenuCommands, runAppCommand } from './extension-commands';
import { AppTabBadge } from './extension-tab-badge';
import { TabKindMark } from './extension-mark';
import { AppTabPane } from './extension-tab-pane';
import { AppSharedSlot } from './extension-shared-slot';
import { appViewStore, residentPageKey, residentPlace } from './extension-view-store';
import { confirmCloseOfUnsaved, reloadAppPage } from './app-page-unsaved';
import { appSurfaceStore, appTabTitle, type AppSharedPresentation } from './extension-surface-store';
import { LOCAL_HOST, peekInstalledAppsTracked, useInstalledApps, type AppTabContributionEntry } from './installed-extensions';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { followLink } from '@/lib/guguLinks';
import { fileTabLabels } from '@renderer/features/tabs/file-tab-label';
import { fileBaseName, filePathKey } from '@renderer/features/sessions/stores/workspace-path';
import { AppFileMark } from './app-file-mark';

/**
 * What the host knows about one open extension tab, stored per tab entry.
 *
 * `filePath` is set when this tab was opened BECAUSE it claimed a file type
 * (behavior tab-extensions:「认领某类文件的打开方式」) — the working-copy-relative
 * path the user asked to open. Absent for a tab opened from the entry rail: that
 * one was opened for its own sake and has no file to show.
 *
 * Set by the host, never by the surface. An extension that could write it would
 * be choosing which file it is looking at, and every file call is bounded by the
 * working copy precisely so that choice is not the extension's.
 */
type AppTabState = {
  filePath?: string;
  /**
   * The host opened `filePath` for an App (`files.openWith`), not the person or an agent of theirs (`open_in_tab`): a file outside the
   * working copy is not read through it (`@@@outside-file`). Its own tab: the person opening the same file gets one of their own.
   */
  byHost?: true;
  /**
   * 改版前(#7052 之前)开出来的那种页签各带一个现发的身份 —— 那时「一种类型可以开很多个」。存档里还留着,
   * 读回来不再用它:一个 App 只有一份,为自己开的那一枚按类型就是唯一的。
   */
  instanceId?: string;
  /**
   * #7317 This tab is one per task (manifest `perSession`), said on the tab itself: a layout restored before the App list
   * has loaded, or one whose App is gone, still knows it is this task's own and keeps it.
   */
  perSession?: true;
};

export class AppTabResource implements TabResource {
  constructor(
    readonly appId: string,
    /** The claimed file this tab was opened for, if it was opened for one. */
    readonly filePath: string | undefined = undefined,
    private readonly readTitle?: () => string,
    private readonly readHoldsUnsaved?: () => boolean,
    /** The host opened `filePath` for an App (`ExtensionTabState.byHost`). */
    readonly byHost = false,
  ) {}

  get holdsUnsaved(): boolean {
    return this.readHoldsUnsaved?.() ?? false;
  }

  get title(): string | undefined {
    return this.readTitle?.();
  }

  dispose(): void {
    // The surface unmounts with the tab. The extension's session outlives it and
    // is torn down on uninstall, not on close.
  }
}

/** An App page on its own (a screen block, a window): `unknown` while no title is known (❌ the raw kind). */
export function useAppPageTab(said: AppSharedPresentation, tabKind: string, file?: string, stored?: string): {
  /** null: what is installed is not known yet (undefined: known, and this App's tab is not in it); `failed`: it could not be read. */
  contribution: AppTabContributionEntry | undefined | null; label: string; tooltip: string; unknown: boolean; failed: Error | null;
  /** Reads what is installed again (with `failed`). */
  retry?: () => Promise<void>;
} {
  const installed = useInstalledApps(LOCAL_HOST);
  if (installed.state !== 'value') {
    const failed = installed.state === 'error' ? installed.error : null;
    const retry = installed.state === 'error' ? installed.retry : undefined;
    if (said.title === null) return { contribution: null, label: '', tooltip: '', unknown: true, failed, retry };
    return { contribution: null, ...appTabTitle(said, said.title), unknown: false, failed, retry };
  }
  const apps = installed.value;
  const contribution = apps.allTabContributions.find((entry) => entry.kind === tabKind);
  const named = file !== undefined && !apps.isChatFile(tabKind, file) ? file : apps.tabTitle(tabKind) ?? stored ?? tabKind;
  return { contribution, ...appTabTitle(said, named), unknown: false, failed: null };
}

/** File and folder pages share the same per-tab navigation context; hidden pages retain their own state. */
/** The tab is one per task (manifest `perSession`, #7317): every task keeps its own, none is moved from another. */
function isPerSession(kind: string): boolean {
  return peekInstalledAppsTracked()?.allTabContributions.find((entry) => entry.kind === kind)?.perSession === true;
}

function appTabNavigation(
  pane: PaneContextValue['pane'] | undefined,
  tabId: string,
  history: TabHistorySnapshot | undefined,
) {
  const opener = pane?.openerOf(tabId);
  const backToConversation =
    (history?.index ?? 0) === 0 && !!opener && pane!.registry.has(opener.kind) && pane!.registry.get(opener.kind).conversation === true;
  return {
    canBack: !!pane?.canGo(tabId, -1),
    canForward: !!history && history.index < history.pages.length - 1,
    backToConversation,
  };
}

function createAppTabContent(appId: string, kind: string) {
  return observer(function AppTabContent({ host, ctx }: TabContentProps) {
    const pane = useContext(PaneContext)?.pane;
    // 并排时屏上有两枚(spec session-page「并排」):挑自己这种里亮着的那枚。
    const activeTab = host.resolvedTabs.find((tab) => tab.isActive && tab.kind === kind);
    const resource = activeTab?.resource;
    if (
      !activeTab ||
      !(resource instanceof AppTabResource) ||
      resource.appId !== appId
    ) {
      return null;
    }
    const history = host.navigationOf(activeTab.tabId);
    const navigation = appTabNavigation(pane, activeTab.tabId, history);
    const place = ctx.place;
    const sessionId = place?.kind === 'session' ? place.sessionId : undefined;
    if (!resource.filePath) {
      return <AppSharedSlot tabKind={kind} sessionId={sessionId} chatId={place?.kind === 'chat' ? place.chatId : undefined} tabId={activeTab.tabId} navigation={navigation} viewState={host.navigationOf(activeTab.tabId)?.pages[host.navigationOf(activeTab.tabId)!.index]?.viewState} perSession={isPerSession(kind)} />;
    }
    return (
      <AppTabPane
        extensionId={appId}
        tabKind={kind}
        sessionId={sessionId ?? null}
        tabId={activeTab.tabId}
        navigation={navigation}
        viewState={history?.pages[history.index]?.viewState}
        filePath={resource.filePath}
        {...(resource.byHost ? { byHost: true } : {})}
      />
    );
  });
}

/**
 * A tab's mark says what it shows, as its title does: a file as the folder list draws it (`AppFileMark`), the folder
 * App's list a folder; only an App's own page carries the App's mark, read live so an upgrade swaps it in place.
 */
const AppTabIcon = observer(function AppTabIcon({ kind, file }: { kind: string; file?: string }) {
  if (file) return <span className="flex shrink-0"><AppFileMark kind={kind} fileName={fileBaseName(file)} context="session" size={12} /></span>;
  return <TabKindMark kind={kind} className="text-foreground-muted [&>svg]:h-3 [&>svg]:w-3" />;
});


function createAppTabBarItem(kind: string, titleOf: () => string) {
  // Observers: the title is read through the replica's MobX tick.
  return observer(function AppTabBarItem({
    tab,
    host,
    ctx,
  }: TabBarItemProps<AppTabResource>) {
    // What the extension has said about *this* tab wins over the manifest:
    // a live title is the whole point of letting it set one. The manifest
    // title stays the fallback, so a tab is never nameless.
    const place = ctx.place;
    const sessionId = place?.kind === 'session' ? place.sessionId : null;
    const own = appSurfaceStore.state(sessionId, tab.tabId);
    // 常驻的那一格对着的是这个任务里那张常驻页,它说的话按页记;认领文件的格才各记各的。
    const claimedFileForSurface =
      tab.resource instanceof AppTabResource ? tab.resource.filePath : undefined;
    const perSession = isPerSession(kind);
    const surface = claimedFileForSurface
      ? own
      : appSurfaceStore.sharedState(residentPageKey(kind, residentPlace({ ...place, tabId: tab.tabId, perSession })));
    // GenericTabItem 是 observer(= React.memo)。每次渲染给一个新数组身份,
    // 那层 memo 就永远比不中 —— 这是「稳定引用确有理由」的那种情况。
    // The file this tab was opened for, when a claim opened it.
    const claimedFile =
      tab.resource instanceof AppTabResource ? tab.resource.filePath : undefined;
    const { translate } = useSessionMessages();
    const kindCommands = useMemo(
      () => [
        // ⚠️ The escape hatch, and the reason a file claim is safe to honour at
        // all: without it, installing an extension could make a file type
        // unopenable — an ability no install may have. Host-provided and first,
        // so it cannot be hidden behind an extension's own entries.
        ...declaredMenuCommands(kind).map((command) => ({
          id: `${kind}:${command.id}`,
          label: command.title,
          group: 'extension',
          run: () => {
            runAppCommand(sessionId, tab.tabId, command.id);
          },
        })),
        // Whatever state the page is in (it did not load, it threw), the person can have it built again from the start.
        {
          id: `${kind}:reload-page`,
          label: translate('extensions.reloadPage'),
          group: 'extension',
          run: () => void reloadAppPage(sessionId, tab.tabId, claimedFile),
        },
        {
          id: `${kind}:app-settings`,
          label: translate('extensions.appSettings'),
          group: 'extension',
          run: () => void followLink({ kind: 'app-detail', extensionId: parseExtensionTabKind(kind)!.extensionId, fromApp: true }),
        },
      ],
      [claimedFile, place, sessionId, tab.tabId, translate]
    );
    // 同一个 App 开着两个不同目录下的同名文件:与文件页签同一条规矩,补上区分它们的那截路径(file-tab-label.ts)。
    const claimedTabs = host.resolvedTabs.filter((t): t is ResolvedTab<AppTabResource> => t.kind === kind && !!(t.resource as AppTabResource).filePath);
    const pathHint = claimedFile
      ? fileTabLabels(claimedTabs.map((t) => ({ path: t.resource.filePath ?? '', title: null })))[claimedTabs.findIndex((t) => t.tabId === tab.tabId)]?.hint
      : undefined;
    const presentation = appTabTitle(surface, titleOf(), claimedFile ? { name: fileBaseName(claimedFile), path: claimedFile, hint: pathHint } : undefined);
    return (
      <GenericTabItem
        tab={tab}
        host={host}
        ctx={ctx}
        // 摩擦单 F95: a tab opened for a file says which file first — two of them, or the App's and the built-in
        // editor's on the same file, would otherwise read the same; the App and, for same-named files, the folder follow
        // in muted text (as a diff tab's group does). The whole path is in the tooltip.
        label={presentation.label}
        hint={presentation.hint}
        tooltip={presentation.tooltip}
        hasError={surface.error !== null}
        preSlot={<AppTabIcon kind={kind} file={claimedFile} />}
        statusSlot={own.dirtyIn !== null
          ? <div className="size-2 rounded-full bg-foreground" title={translate('session.unsavedChanges')} />
          : <AppTabBadge badge={surface.badge} />}
        // Declared entries sit after the engine's own (close, split, …): the
        // host's commands are the ones a user expects in a fixed place, and an
        // extension does not get to push them down.
        kindCommands={kindCommands}
      />
    );
  });
}

function initializeAppTab(
  appId: string,
  kind: string,
  entry: TabEntry<AppTabState>,
  ctx: TabViewContext,
  titleOf: () => string,
): AppTabResource {
  return new AppTabResource(
    appId,
    entry.state?.filePath,
    () => {
      if (entry.state?.filePath) return fileBaseName(entry.state.filePath);
      const surface = appSurfaceStore.sharedState(
        residentPageKey(kind, residentPlace({ ...ctx.place, tabId: entry.tabId, perSession: isPerSession(kind) })),
      );
      return appTabTitle(surface, titleOf()).label;
    },
    () => appSurfaceStore.state(ctx.place?.kind === 'session' ? ctx.place.sessionId : null, entry.tabId).dirtyIn !== null,
    entry.state?.byHost === true,
  );
}

function appTabOpenState(kind: string, args: AppTabState): AppTabState {
  if (args?.filePath) return { filePath: args.filePath, ...(args.byHost ? { byHost: true } : {}) };
  return isPerSession(kind) ? { perSession: true } : {};
}

/**
 * Builds a tab provider for one `contributes.tabs` entry of one extension.
 *
 * One provider per contribution, created at runtime from the manifest: an
 * extension's tab types are only knowable once it is installed. Refs #2374.
 */
export function createAppTabProvider(
  appId: string,
  tabName: string
): TabProvider<string, AppTabState, AppTabResource, AppTabState> {
  const kind = extensionTabKind(appId, tabName);
  const TabContent = createAppTabContent(appId, kind);

  // Read at render time: a provider registers once per kind, so a captured title would outlive an upgrade's rename.
  const titleOf = (): string => peekInstalledAppsTracked()?.tabTitle(kind) ?? tabName;

  return createTabProvider({
    kind,
    resourceKey: (state: AppTabState) => (state?.filePath ? `${state.byHost ? 'host\u0000' : ''}${filePathKey(state.filePath)}` : 'app'),
    // Its own page beside the conversation takes the width its manifest declares (`sideWidth`, read now: an update can
    // change it); a file opened in it is the conversation's peer, half each.
    sideWidth: (state: AppTabState) => (state?.filePath ? undefined : peekInstalledAppsTracked()?.sideWidth(kind)),
    onBeforeOpen: (args: AppTabState) => appTabOpenState(kind, args),
    initialize: (entry, _handle, ctx) => initializeAppTab(appId, kind, entry, ctx, titleOf),
    dispose: (entry, resource: AppTabResource, ctx) => {
      // A reopened tab starts at its manifest title, not at what an earlier one was told.
      const sessionId = ctx.place?.kind === 'session' ? ctx.place.sessionId : null;
      appSurfaceStore.forget(sessionId, entry.tabId);
      resource.dispose();
    },
    onBeforeClose: (entry, _resource, ctx) => confirmCloseOfUnsaved(ctx.place?.kind === 'session' ? ctx.place.sessionId : null, entry.tabId, entry.state?.filePath),
    closed: (tabId, ctx) => appViewStore.closeSlot(ctx.place?.kind === 'session' ? ctx.place.sessionId : null, tabId),

    TabBarItem: createAppTabBarItem(kind, titleOf),

    TabBarItemDragPreview: observer(function AppTabDragPreview() {
      return (
        <GenericTabDragPreview
          preSlot={<AppTabIcon kind={kind} />}
          label={titleOf()}
        />
      );
    }),

    TabContent,
  });
}
