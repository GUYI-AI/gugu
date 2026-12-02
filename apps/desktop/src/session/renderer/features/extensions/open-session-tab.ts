import { when } from 'mobx';
import type { TabOpenIntent } from '@shared/view-state';
import { asProvisioned, getSessionPageStore } from '@renderer/features/sessions/stores/session-selectors';
import { sessionConversationTabId } from '../sessions/view/session-pane-policy';
import { sessionPaneReady } from '../sessions/session-pane-ready';
import { rendererLogger } from '../../../../lib/log';

const sessionLog = rendererLogger('gugu-session');

/** Opens a host-validated HTTP(S) URL in the owning task without changing routes. */
export function openHostRequestedAppInSessionWhenReady({
  projectId,
  sessionId,
  tabKind,
  intent,
  reveal = false,
  tabId,
  ifAbsent = false,
  onResult,
  timeout = 10_000,
}: {
  projectId: string;
  sessionId: string;
  tabKind: string;
  intent: TabOpenIntent;
  reveal?: boolean;
  tabId?: string;
  ifAbsent?: boolean;
  onResult: (result: { success: boolean; error?: string }) => void;
  timeout?: number;
}): () => void {
  return when(
    sessionPaneReady(projectId, sessionId),
    () => {
      void (async () => {
        const session = asProvisioned(getSessionPageStore(projectId, sessionId));
        try {
          if (!session?.viewModel) throw new Error('target session pane is unavailable');
          if (ifAbsent && tabKind === 'computer-use.preview') {
            const { revealLiveWindow } = await import('../live-window/reveal-live-window');
            await revealLiveWindow(projectId, sessionId, 'computer');
            onResult({ success: true }); return;
          }
          // 刚装上的扩展,渲染层得先登记过它的页签,`kind` 才认得出来。设置页那条路装完自己
          // 会补一次登记(ExtensionsSettingsCard),而 agent 那条路整个装在主进程里,渲染层
          // 压根没听说过这次安装 —— 不补这一下,「装上、马上打开」必然打不开。补登记是幂等的。
          if (!session.viewModel.activePane.registry.has(tabKind)) {
            // 动态 import:登记模块要拉进整套扩展页签 UI,而这条补登记是**少见分支**(只有
            // 「刚装上、马上打开」才会走)。静态引它等于让每个 import 这个 store 的地方都背上
            // 那棵子树 —— 实测会把它拖进单测的模块图,在 telemetry 的模块级副作用上炸掉。
            const { registerInstalledAppTabs: registerInstalledExtensionTabs } = await import(
              './register-extension-tabs'
            );
            await registerInstalledExtensionTabs();
          }
          // ❌ 不许在这里回 success:`paneLayout.open` 对不认识的 kind 只 console.warn 然后
          // 返回,不抛 —— 照原样往下走,宿主会收到一句「开好了」,而屏幕上什么都没有。
          if (!session.viewModel.activePane.registry.has(tabKind)) {
            throw new Error(`"${tabKind}" is not a tab kind this window knows about`);
          }
          // #7317 宿主自己替任务开的(第一次用 Computer Use):这个任务里已经有一枚,在哪都不动它。
          if (ifAbsent && session.viewModel.paneLayout.groups.some((group) => [...group.pane.entries.values()].some((entry) => entry.kind === tabKind))) {
            onResult({ success: true });
            return;
          }
          if (reveal) {
            // #6387 一个链接 / 一次横幅点击 = 「把那个扩展给我看」,❌ 每点一次叠一个新 tab。
            // 这个任务里已经开着同一类的,切过去即可;没有才新开。
            // 点名了哪一格(横幅是那一格发的)且它还开着,就是它;否则取同类的第一个。
            const layout = session.viewModel.paneLayout;
            const candidates = layout.groups.flatMap((group) =>
              [...group.pane.entries.values()]
                .filter((entry) => entry.kind === tabKind)
                .map((entry) => ({ group, entry }))
            );
            const found =
              candidates.find(({ entry }) => entry.tabId === tabId) ?? candidates[0];
            if (found) {
              layout.setActiveGroup(found.group.paneId);
              found.group.pane.setActiveTab(found.entry.tabId);
              onResult({ success: true });
              return;
            }
          }
          // Through `paneLayout`, not `activePane`: an extension tab kind is a runtime
          // string (`<id>.<tab>`), which is what the pane layout takes and what the
          // 「+ 添加面板」menu already uses. `activePane.open` is typed to the built-in
          // kinds and cannot name one. It lands beside the conversation, the same place a file
          // or a page lands (spec gugu-plugin「在工作区打开文件」:`app_tab` 同样开在对话右边).
          session.viewModel.paneLayout.open(
            tabKind,
            {},
            // `reveal` = 人点的(横幅、gugu://ext 链接):要看它,亮出来;agent 请上屏的不切走用户正看着的。
            { from: sessionConversationTabId(session.viewModel.paneLayout, sessionId), intent: reveal ? intent : 'beside', activate: reveal },
          );
          onResult({ success: true });
        } catch (error) {
          onResult({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      })();
    },
    {
      timeout,
      onError: (error: unknown) => {
        sessionLog.error({
          projectId,
          sessionId,
          tabKind,
          error,
        }, 'Timed out opening a host-validated extension tab');
        onResult({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    },
  );
}
