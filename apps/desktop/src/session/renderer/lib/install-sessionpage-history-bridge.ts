import { reaction } from 'mobx';
import {
  installSessionpageHistoryBridge,
  type SessionpageHistoryBridgeWindow,
} from '../../../lib/session/sessionpageHistoryBridge';
import { navigateBack, navigateForward } from '@renderer/lib/components/nav-buttons';
import { appState } from '@renderer/lib/stores/app-state';

// The shell reads and moves the session page's own history through this bridge.
function installSessionpageHistory(w: Window): void {
  // 删除最后一条前进记录时 index 可能不动；窗口跟着屏走（不记步）时能不能退、能不能进也会变而 index 不动：修订号两位单独记。
  const revision = () => appState.history.index * 4 + Number(appState.history.canGoBack) * 2 + Number(appState.history.canGoForward);
  installSessionpageHistoryBridge(w as unknown as SessionpageHistoryBridgeWindow, {
    canGoBack: () => appState.history.canGoBack,
    canGoForward: () => appState.history.canGoForward,
    back: () => navigateBack(appState.history.canGoBack),
    forward: () => navigateForward(appState.history.canGoForward),
    subscribe: (listener) => reaction(revision, () => listener()),
    get: revision,
  });
}

installSessionpageHistory(window);
