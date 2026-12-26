import { computerPaneReadChannel, computerPaneResultChannel } from '@shared/events/appEvents';
import { computerChatTabs } from '@renderer/features/chats/chat-tabs/chat-layouts';
import { readAuxLayers } from '@renderer/app/aux-layers';
import { commandRegistry } from '@renderer/lib/commands/registry';
import { followMovedFiles } from '@renderer/features/sessions/file-view/follow-moved-files';
import { receivedCanonicalPath } from '@gugu/session-shared/canonical-path';
import { findSessionAnywhere } from '@renderer/features/sessions/stores/session-selectors';
import { workspaceFolder, workspaceSession } from '@shared/extensions/app-runtime-protocol';
import { useEffect } from 'react';
import { openRequestedGroupParticipant } from '@renderer/features/chats/open-group-participant-session';
import { computerSessionTabs, readSessionPaneTabs, wakeBrowserPage } from '@renderer/features/sessions/stores/session-pane-tabs';
import { followOpenedLink, openLink } from '@/lib/guguLinks';
import { platform } from '@/platform';
import { GROUP_FILE_NOT_OPENED } from '@shared/extensions/app-runtime-protocol';
import { openSessionInSessionWhenReady } from '@renderer/features/sessions/open-session-in-session';
import { isScreenView, showSessionBeside } from './screen-layout-actions';
import { appState } from '@renderer/lib/stores/app-state';
import { answerMachinePreviewReads } from '@renderer/features/sessions/workspace-backend/machine-preview-reads';
import { answerAppFileWatches } from '@renderer/features/apps/app-file-watches-elsewhere';
import { notify } from '@/lib/notices';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { watchWorkspacePath } from '@renderer/features/sessions/workspace-backend/watch-directory';
import { retryServerVersionMatch } from '@/lib/serverVersionRetry';
import { getProjectManagerStore } from '@renderer/features/projects/stores/project-selectors';
import { getSessionPageStore, getWorkspaceForSession } from '@renderer/features/sessions/stores/session-selectors';
import { log } from '@renderer/utils/logger';
import {
  manageSessionTabsWhenReady,
  openHostRequestedBrowserInSessionWhenReady,
  openHostRequestedFileInSessionWhenReady,
} from '@renderer/features/sessions/stores/open-file-in-file-editor';
import { stageAppTab, unstageAppTab } from '@renderer/features/apps/app-agent-stage';
import { openHostRequestedAppInSessionWhenReady } from '@renderer/features/apps/open-session-tab';
import { toast } from '@renderer/lib/hooks/use-toast';
import { events, rpc, rpcOn } from '@renderer/lib/ipc';
import { machineRegistry } from '@renderer/lib/machine-routing';
import { machineLink, machineLinkState, onMachineReconnected } from '@renderer/lib/machine-clients';
import { useNavigate } from '@renderer/lib/layout/navigation-provider';
import { revealSessionpage } from '@/hooks/useSessionpageReveal';
import { useShowModal } from '@renderer/lib/modal/modal-provider';
import { openShellSettings } from '@renderer/lib/open-shell-settings';
import {
  menuCloseChannel,
  menuCloseHandlerChannel,
  menuOpenSettingsChannel,
  menuQuitRequestedChannel,
  notificationFocusSessionChannel,
  appFileHeardElsewhereChannel,
  appFileWatchElsewhereChannel,
  appFileMachineOutdatedChannel,
  remotePreviewReadChannel,
  remotePreviewReadResultChannel,
  sessionManageTabsChannel,
  sessionManageTabsResultChannel,
  sessionOpenFileInPaneChannel,
  workingCopyMovedChannel,
  sessionOpenFileInPaneResultChannel,
  sessionOpenBrowserInPaneChannel,
  sessionCancelBrowserAcquireChannel,
  sessionOpenBrowserInPaneResultChannel,
  sessionOpenAppInPaneChannel,
  sessionOpenAppInPaneResultChannel,
} from '@shared/events/appEvents';
import { browserLinkCopiedChannel } from '@shared/events/browserEvents';
import { listenForBrowserNotices } from '@renderer/features/browser/browser-notices';

export function AppMenuEvents() {
  const { navigate } = useNavigate();
  const showConfirmQuitModal = useShowModal('confirmActionModal');

  // 应用菜单「设置…」(⌘,):设置是壳的弹窗,在哪个 tab 上按都开它。本页常驻挂载(切走只是藏起来),
  // 所以这条 IPC 在「消息」「通讯录」上一样收得到。
  useEffect(() => events.on(menuOpenSettingsChannel, () => openShellSettings()), []);

  // Links the OS hands the desktop app, opened as a click in a message is. Taken here because this page is up only once its
  // last view is restored, which would replace what a link opened. A phone has its own taker (ServerLoginApproveHost).
  useEffect(() => platform.kind === 'electron'
    ? platform.subscribeOpenedLinks?.(followOpenedLink, (error) => log.error('Links opened outside the app are unavailable', { error }))
    : undefined, []);
  // 应用菜单「关闭」(⌘W,mac 上菜单先于页面拿到它):同一份登记里 ⌘W 的两条,窄的先答 —— 拿着焦点的那块有页签就关页签,
  // 否则关窗。和在页面里直接按 ⌘W 走的是同一个结果。
  // 认领「关闭」:主进程只在有人认领时才把 ⌘W 交过来,否则自己关窗(登录页、崩溃、重载时 ⌘W 照样能关)。
  useEffect(() => bindNativeCloseMenu(), []);

  useEffect(() => {
    return events.on(menuQuitRequestedChannel, () => {
      showConfirmQuitModal({
        title: 'Quit gugu?',
        description: 'Active terminal sessions and running agents will stop when the app quits.',
        confirmLabel: 'Quit',
        onSuccess: () => {
          void rpc.app.quit();
        },
      });
    });
  }, [showConfirmQuitModal]);

  useEffect(() => {
    return events.on(browserLinkCopiedChannel, ({ kind }) => {
      const title =
        kind === 'url'
          ? 'Browser URL copied'
          : kind === 'image'
            ? 'Image URL copied'
            : 'Link copied';
      toast({ title });
    });
  }, []);

  useEffect(() => listenForBrowserNotices(), []);

  useEffect(() => bindSessionFocusRequests(navigate), [navigate]);

  useEffect(
    () =>
      events.on(workingCopyMovedChannel, ({ workspace, from, to }) => {
        const sessionId = workspaceSession({ workspace });
        const found = sessionId ? findSessionAnywhere(sessionId) : undefined;
        if (!found) return;
        followMovedFiles(found.viewModel.paneLayout, found.viewModel.workspace?.path, from, to);
      }),
    []
  );

  useEffect(() => {
    const disposers = new Set<() => void>();
    const unlisten = events.on(sessionOpenFileInPaneChannel, (request) => {
      const dispose = openHostRequestedFileInSessionWhenReady({
        ...request,
        intent: request.intent === 'pinned' ? 'newTab' : 'navigate',
        onResult: (result) => {
          events.emit(sessionOpenFileInPaneResultChannel, {
            requestId: request.requestId,
            ...result,
            ...(result.success ? { tabs: readSessionPaneTabs(request.projectId, request.sessionId) } : {}),
          });
        },
      });
      disposers.add(dispose);
    });
    return () => {
      unlisten();
      disposers.forEach((dispose) => dispose());
      disposers.clear();
    };
  }, []);

  // A file call its machine is too old for: one notice a machine, whose button updates it the way a device row's retry does,
  // and lands on that row, which says how it goes.
  useEffect(
    () =>
      events.on(appFileMachineOutdatedChannel, ({ deviceId, label }) => {
        const key = `machine-outdated:${deviceId}`;
        const failed = () => notify({ key, title: translateSessionMessage('remoteHost.status.updateFailed', { device: label }), tier: 'error' });
        notify({
          key,
          title: translateSessionMessage('remoteHost.notice.serverTooOld', { device: label }),
          tier: 'error',
          action: {
            label: translateSessionMessage('remoteHost.notice.updateMachine'),
            onClick: () => {
              openShellSettings('devices');
              void retryServerVersionMatch(deviceId).then((requested) => {
                if (!requested) failed();
              }, failed);
            },
          },
        });
      }),
    []
  );

  // A page hearing a file or folder on another machine: that machine's changes reach this window, not main.
  useEffect(
    () =>
      answerAppFileWatches({
        onRequest: (handler) => events.on(appFileWatchElsewhereChannel, handler),
        reply: (heard) => events.emit(appFileHeardElsewhereChannel, heard),
        locate: async (place) => {
          // A project folder: its workspace there, as that machine resolves it for its reads — nothing is opened in this window.
          const folder = workspaceFolder({ workspace: place });
          if (folder) {
            const { projectId, workspaceId } = await rpcOn(folder.deviceId).sessionTimeline.resolveFolderWorkspace(folder.path);
            machineRegistry.propose(folder.deviceId, [projectId, workspaceId]);
            return { projectId, workspaceId, root: receivedCanonicalPath(folder.path) };
          }
          const sessionId = workspaceSession({ workspace: place });
          if (!sessionId) return null;
          for (const projectId of getProjectManagerStore().projects.keys()) {
            const workspaceId = getSessionPageStore(projectId, sessionId)?.workspaceId;
            const workspace = getWorkspaceForSession(projectId, sessionId);
            if (workspaceId && workspace) return { projectId, workspaceId, root: receivedCanonicalPath(workspace.path) };
          }
          return null;
        },
        link: (place) => {
          const folder = workspaceFolder({ workspace: place });
          const state = folder ? machineLinkState(folder.deviceId) : 'open';
          return state === 'open' || state === 'tooOld' ? state : 'away';
        },
        whenBack: (place, again) => {
          const folder = workspaceFolder({ workspace: place });
          return folder ? onMachineReconnected(folder.deviceId, again) : () => undefined;
        },
        whenLost: ({ projectId }, lost) => {
          const machine = machineRegistry.machineOf(projectId);
          if (!machine) return () => undefined;
          let open = machineLinkState(machine) === 'open';
          return machineLink(machine).onStateChange(() => {
            const now = machineLinkState(machine) === 'open';
            if (open && !now) lost();
            open = now;
          });
        },
        watch: ({ projectId, workspaceId }, path, kind, changed, refused) => watchWorkspacePath(projectId, workspaceId, path, changed, kind, refused),
        warn: (message, data) => log.warn(message, data),
      }),
    []
  );

  // #6264 别的机器上的网页 / HTML 预览:主进程的 `gugu-preview://` 要一块字节,按项目所在的机器去取。
  useEffect(
    () =>
      answerMachinePreviewReads({
        onRequest: (handler) => events.on(remotePreviewReadChannel, handler),
        reply: (result) => events.emit(remotePreviewReadResultChannel, result),
        read: async (projectId, workspaceId, chunk) => {
          const result = await rpc.workspace.files.readChunk(projectId, workspaceId, chunk);
          if (result.success) return result.data;
          throw Object.assign(new Error(String(result.error.type)), { code: String(result.error.type) });
        },
      }),
    []
  );

  useEffect(() => bindBrowserPaneRequests(), []);

  useEffect(() => {
    const disposers = new Set<() => void>();
    const unlisten = events.on(sessionOpenAppInPaneChannel, (request) => {
      // 从会话页外面来的(扩展横幅、gugu://ext 链接):先把那个任务带到屏幕上。
      if (request.reveal) {
        navigate('session', { projectId: request.projectId, sessionId: request.sessionId });
        revealSessionpage();
      }
      const dispose = openHostRequestedAppInSessionWhenReady({
        ...request,
        intent: request.intent === 'pinned' ? 'newTab' : 'navigate',
        onResult: (result) => {
          events.emit(sessionOpenAppInPaneResultChannel, {
            requestId: request.requestId,
            ...result,
            ...(result.success ? { tabs: readSessionPaneTabs(request.projectId, request.sessionId) } : {}),
          });
        },
      });
      disposers.add(dispose);
    });
    return () => {
      unlisten();
      disposers.forEach((dispose) => dispose());
      disposers.clear();
    };
  }, [navigate]);

  useEffect(() => events.on(computerPaneReadChannel, ({ requestId, projectId, sessionId, chatIds, close, wake, rest }) => {
    const read = () => [...computerSessionTabs(projectId, sessionId), ...computerChatTabs(chatIds)];
    const named = (tabId?: string) => tabId === undefined ? undefined : read().find((tab) => tab.tabId === tabId);
    const closing = named(close);
    const waking = named(wake);
    const resting = named(rest);
    if (waking?.app) stageAppTab(waking.app);
    if (resting?.app) unstageAppTab(resting.app);
    void Promise.resolve(closing ? closing.pane.requestCloseTabs([closing.tabId]) : waking && wakeBrowserPage(waking)).finally(() =>
      events.emit(computerPaneResultChannel, { requestId, tabs: read().map(({ pane: _pane, app: _app, ...tab }) => tab) }));
  }), []);

  useEffect(() => {
    const disposers = new Set<() => void>();
    const off = events.on(sessionManageTabsChannel, (request) => {
      disposers.add(manageSessionTabsWhenReady({ ...request, onResult: (result) => {
        events.emit(sessionManageTabsResultChannel, { requestId: request.requestId, ...result });
      } }));
    });
    return () => { off(); disposers.forEach((dispose) => dispose()); };
  }, []);

  return null;
}

function bindNativeCloseMenu(): () => void {
  const stop = events.on(menuCloseChannel, ({ tabFirst, frameName }) => {
    const doc = frameName ? readAuxLayers().find(layer => layer.doc.defaultView?.name === frameName)?.doc : document;
    if (doc) commandRegistry.dispatch(tabFirst ? ['session.tabClose', 'app.closeWindow'] : 'app.closeWindow', undefined, doc);
  });
  events.emit(menuCloseHandlerChannel, true);
  return () => {
    stop();
    events.emit(menuCloseHandlerChannel, false);
  };
}

function bindSessionFocusRequests(navigate: ReturnType<typeof useNavigate>['navigate']): () => void {
  const disposers = new Set<() => void>();

  const unlisten = events.on(
    notificationFocusSessionChannel,
    ({ projectId, sessionId, beside, groupParticipantRequestId }) => {
      const groupEntry = sessionId ? openRequestedGroupParticipant({ projectId, sessionId }, groupParticipantRequestId) : undefined;
      if (groupEntry) {
        disposers.add(groupEntry);
        return;
      }
      // An Agent card on the screen view: beside what is there, the layout kept.
      if (beside && sessionId && isScreenView(appState.navigation.currentViewId)) {
        disposers.add(openSessionInSessionWhenReady({ projectId, sessionId, onReady: () => showSessionBeside({ projectId, sessionId }) }));
        return;
      }
      navigate('session', { projectId, sessionId: sessionId });
      revealSessionpage(); // a banner's click, or a composer an App named: the session in front, from any page
      if (!sessionId) return;

      const dispose = openSessionInSessionWhenReady({ projectId, sessionId });

      disposers.add(dispose);
    }
  );

  return () => {
    unlisten();
    disposers.forEach((dispose) => dispose());
    disposers.clear();
  };
}

function bindBrowserPaneRequests(): () => void {
  const disposers = new Set<() => void>();
  const acquisitions = new Map<string, () => void>();
  const cancel = events.on(sessionCancelBrowserAcquireChannel, ({ requestId }) => {
    acquisitions.get(requestId)?.();
    acquisitions.delete(requestId);
  });
  const unlisten = events.on(sessionOpenBrowserInPaneChannel, (request) => {
    // A group's file (session_open_in_tab with a gugu-file link, 摩擦单 F10): opened in its group, as a chat link is.
    const groupFileOpened = openLink(request.linkTarget ?? request.url);
    if (groupFileOpened !== null) {
      void groupFileOpened.then(
        (opened) =>
          events.emit(
            sessionOpenBrowserInPaneResultChannel,
            opened
              ? { requestId: request.requestId, success: true }
              : { requestId: request.requestId, success: false, error: GROUP_FILE_NOT_OPENED },
          ),
        (error: unknown) =>
          events.emit(sessionOpenBrowserInPaneResultChannel, {
            requestId: request.requestId,
            success: false,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
      return;
    }
    const dispose = openHostRequestedBrowserInSessionWhenReady({
      ...request,
      intent: request.intent === 'pinned' ? 'newTab' : 'navigate',
      onResult: (result) => {
        acquisitions.delete(request.requestId);
        events.emit(sessionOpenBrowserInPaneResultChannel, {
          requestId: request.requestId,
          ...result,
          ...(result.success ? { tabs: readSessionPaneTabs(request.projectId, request.sessionId) } : {}),
        });
      },
    });
    disposers.add(dispose);
    if (request.acquire) acquisitions.set(request.requestId, dispose);
  });
  return () => {
    unlisten();
    cancel();
    disposers.forEach((dispose) => dispose());
    disposers.clear();
  };
}
