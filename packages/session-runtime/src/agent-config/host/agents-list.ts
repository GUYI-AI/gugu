import type {
  AgentConfigEntry,
  AgentConfigList,
  AuthStatusModelState,
  DependencyState,
} from '@gugu/session-core/workspace-server';
import { applyAuthExpiry, type AuthExpiryMarks } from '../runtime/auth-expiry';
import {
  createAgentConfigAgentsLiveHost,
  createAgentConfigAgentsModel,
  publishLiveModelState,
  type AgentConfigAgentsLiveHost,
} from '../state/live-models';

export type AgentListProvider = {
  id: string;
  name: string;
  installOptions: AgentConfigEntry['installOptions'];
};

/** One sign-in cell as the worker read it: `auth`, `programAuth[program]` or `connectionAuth[connectionId]`. */
export type AgentAuthCell = {
  providerId: string;
  program?: string;
  connectionId?: string;
  auth: AuthStatusModelState;
};

const UNREAD: AuthStatusModelState = { status: { kind: 'unknown' }, login: null };

/**
 * `agents.list` 的唯一持有者,住在宿主(主进程)里。
 *
 * 一行 = 这台机器上这家 agent 装没装(宿主那本账的读数)+ 登没登(worker 探到 / 登录推进到的那几格)。
 * 装没装本来就是宿主的账;「登录已失效」标记的文件宿主也读得到。所以**只订阅、不探测**的面答得出来,
 * ❌ 为了这份列表起 worker。worker 只在有人要探登录、要登录时起,它每改一格就把整格推来(`acceptAuthCell`)。
 */
export class AgentConfigListOwner {
  private readonly agentsHost = createAgentConfigAgentsLiveHost();
  private readonly model = createAgentConfigAgentsModel(this.agentsHost);
  private readonly providers: ReadonlyMap<string, AgentListProvider>;
  private list: AgentConfigList = {};

  constructor(providers: readonly AgentListProvider[], private readonly expiry: AuthExpiryMarks) {
    this.providers = new Map(providers.map((provider) => [provider.id, provider]));
    const now = Date.now();
    this.publish(Object.fromEntries(providers.map((provider) => [provider.id, this.seed(provider, now)])));
    // 上次运行留下的标记:读完盘就翻成「登录已失效」,❌ 等到有人来探才翻。
    void expiry.ready.then(() => this.applyExpiryMarks());
  }

  liveHost(): AgentConfigAgentsLiveHost {
    return this.agentsHost;
  }

  current(): AgentConfigList {
    return this.list;
  }

  /** 宿主那本账的读数。伴随程序在账上自成一行,这张名单按插件列,❌ 给它编插件条目。 */
  acceptHostReadings(readings: readonly DependencyState[]): void {
    let next = this.list;
    for (const reading of readings) {
      const current = next[reading.id];
      if (current) next = { ...next, [reading.id]: { ...current, install: reading } };
    }
    this.publish(next);
  }

  acceptAuthCell({ providerId, program, connectionId, auth }: AgentAuthCell): void {
    const current = this.list[providerId];
    if (!current) return;
    this.publish({
      ...this.list,
      [providerId]: connectionId
        ? { ...current, connectionAuth: { ...current.connectionAuth, [connectionId]: auth } }
        : program === undefined
          ? { ...current, auth }
          : { ...current, programAuth: { ...current.programAuth, [program]: auth } },
    });
  }

  /** worker 没了,它探到的那几格也跟着没了:回到「没读过」,再按盘上的标记翻一次。装没装不动。 */
  async forgetAuth(): Promise<void> {
    const next: AgentConfigList = {};
    for (const [id, entry] of Object.entries(this.list)) {
      const { programAuth: _program, connectionAuth: _connection, ...rest } = entry;
      next[id] = { ...rest, auth: UNREAD };
    }
    this.publish(next);
    await this.expiry.reload();
    this.applyExpiryMarks();
  }

  dispose(): void {
    this.agentsHost.dispose();
  }

  private applyExpiryMarks(): void {
    for (const providerId of this.expiry.providers()) {
      const current = this.list[providerId];
      if (!current) continue;
      this.acceptAuthCell({
        providerId,
        auth: { ...current.auth, status: applyAuthExpiry(current.auth.status, true) },
      });
    }
  }

  private seed(provider: AgentListProvider, checkedAt: number): AgentConfigEntry {
    return {
      providerId: provider.id,
      name: provider.name,
      install: { id: provider.id, category: 'agent', status: 'missing', version: null, path: null, checkedAt },
      auth: UNREAD,
      installOptions: provider.installOptions,
    };
  }

  private publish(list: AgentConfigList): void {
    const previous = this.list;
    this.list = list;
    publishLiveModelState(this.model.states.list, list, previous);
  }
}
