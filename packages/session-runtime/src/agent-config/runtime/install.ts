import {
  type DependencyState,
  type HostDependencyManager,
} from '@gugu/session-core/deps/runtime';
import type {
  AgentConfigRefreshError,
  AgentInstallError,
  AgentInstallProgress,
  AgentUninstallError,
} from '@gugu/session-core/workspace-server';
import { err, ok, type Result } from '@gugu/session-shared';
import type { LiveJobContext } from '@gugu/session-wire';
import type { AgentConfigRuntimeDeps } from './types';

type InstallStrategy = { kind: 'package-manager'; method?: string };
type UninstallStrategy = { kind: 'package-manager'; method?: string };

/**
 * 无头 runtime 里**没有**安装通道:托管安装靠的是随桌面端打包的那份 mise,它不在这个进程里。
 *
 * ❌ 这里曾经有两条腿:一条 `$SHELL -lc` 的直装 runner,一条绕过 `HostDependencyManager`
 * 的 `custom` 自定义命令。两条都删了(#6098)—— 一台机器上两套「装没装」的口径,正是
 * worker 侧 `ours` 恒 false、用户选的那一份看不见这类不一致的根。
 * ⇒ 这里如实说「这儿装不了」,❌ 不许再折成 `command-failed`。
 */
const NO_INSTALL_CHANNEL = {
  type: 'unsupported-host' as const,
  message: 'Installing agents needs the Gugu desktop app running on this computer.',
};

/**
 * worker 这一侧的安装入口:只剩「刷新 / 装 / 卸」三件事的答话。
 *
 * ❌ 这里不再持有 `agents.list`:那份列表只在宿主(`AgentConfigListOwner`),装没装的读数宿主自己就有,
 * 这个进程收到的那本账副本只给 `agentHost` 解析 CLI 用。
 */
export class AgentInstallManager {
  private readonly manager: HostDependencyManager;
  private readonly providerIds: ReadonlySet<string>;

  constructor(deps: AgentConfigRuntimeDeps) {
    this.providerIds = new Set(deps.agentHost.getAll().map((provider) => provider.metadata.id));
    this.manager = deps.agentHost.dependencies;
  }

  initialize(): void {
    this.manager.initialize();
  }

  async refresh(input: {
    providerId?: string;
  }): Promise<Result<void, AgentConfigRefreshError>> {
    if (input.providerId) {
      if (!this.providerIds.has(input.providerId)) {
        return err({ type: 'unknown-provider' as const, providerId: input.providerId });
      }
      await this.manager.probe(input.providerId);
      return ok();
    }
    await this.manager.probeCategory('agent');
    return ok();
  }

  async install(
    providerId: string,
    _strategy: InstallStrategy,
    _ctx: LiveJobContext<AgentInstallProgress>
  ): Promise<Result<DependencyState, AgentInstallError>> {
    if (!this.providerIds.has(providerId)) {
      return err({ type: 'unknown-provider', providerId });
    }
    return err(NO_INSTALL_CHANNEL);
  }

  async uninstall(
    providerId: string,
    _strategy?: UninstallStrategy
  ): Promise<Result<DependencyState, AgentUninstallError>> {
    if (!this.providerIds.has(providerId)) {
      return err({ type: 'unknown-provider', providerId });
    }
    // 卸载与安装同源:咕咕没装过的东西它也拆不掉,这个进程里连执行器都没有。
    return err(NO_INSTALL_CHANNEL);
  }

  dispose(): void {
    // The machine-scoped AgentPluginHost owns execution-context disposal through its scope.
  }
}
