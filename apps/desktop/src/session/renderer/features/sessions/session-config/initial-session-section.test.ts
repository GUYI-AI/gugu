import type { ChatComposerProps, PromptEditorRef } from '@gugu/session-ui/react/components';
import { QueryClientProvider } from '@tanstack/react-query';
import { SubscriptionConnections } from '@renderer/features/settings/subscriptions/SubscriptionConnections';
import { observer } from 'mobx-react-lite';
import { composerDrafts } from '../composer-drafts';
import { useCreateSessionCallback } from '../create-session-modal/use-create-session-callback';
import { draftPermissionMode } from './initial-session-derive';
import { NewSessionComposer } from '../new-session-composer';
import { pluginRegistry } from '@gugu/session-plugins/agents';
import type { GuguPermissionMode } from '@gugu/session-core/acp';
import type { AgentCapabilities } from '@shared/core/agents/agent-payload';
import type { CreateSessionState } from '../create-session-modal/use-create-session-state';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/connection', () => import('../../../../../../../../tests/support/quietConnection'));
const installAgents = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/components/firstRun/agent-installer', () => ({ installAgents }));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionManagerStore: () => ({ createSession: mocks.createSession }),
  getSessionPageStore: () => ({ workspaceId: 'workspace' }),
  sessionViewKind: () => 'ready',
  asProvisioned: (value: unknown) => value,
}));
vi.mock('@renderer/features/sessions/stores/page-sessions-lookup', async original => ({
  ...(await original<object>()), lookupPageSessions: () => ({ archiveSession: mocks.archiveSession }),
}));
vi.mock('@/lib/sessionPublication', async original => ({ ...(await original<object>()), getRendererSession: () => ({ user: { id: 'fixture-owner' } }) }));
vi.mock('@renderer/lib/shell-port', async original => {
  const actual = await original<typeof import('@renderer/lib/shell-port')>();
  return { ...actual, shellPort: () => ({ ...actual.shellPort(), ensureAgentAddress: async () => ({ chatId: 'fixture-chat' }) }) };
});

vi.mock('@/lib/supabase', () => ({
  dataClient: () => { throw new Error('Initial composer tests must not access the cloud'); },
  identityDb: {},
  getCurrentAuthUserId: () => 'fixture-owner',
}));
// The composer's Gugu group derives from the account's catalog (platform-model-catalog.ts). These tests describe a
// catalog by what the host used to answer per engine (`platformCatalog(response)`): its models are the account's rows;
// a host reason code is the account catalog failing (the group absent, the reason said).
vi.mock('@/lib/agentModelSelection', async () => {
  const { SESSIONPAGE_PLATFORM_CATALOG_CHANNEL: channel } = await import('@shared/core/agents/platform-model');
  return {
    readAgentModelSelection: vi.fn(),
    fetchPlatformModelCatalog: async () => {
      const response = await mocks.invoke(channel, {}) as { models?: Array<PlatformModelOption>; catalogError?: string | null };
      if (response.catalogError) throw new Error(response.catalogError);
      return (response.models ?? []).map((model) => ({
        id: model.id, displayName: model.displayName, protocols: [model.protocol], enabled: true,
        requiresMembership: model.requiresMembership === true, hidden: model.hidden === true,
        creditMultiplier: model.creditMultiplier ?? null,
        creditMultipliers: model.creditMultiplier ? { [model.protocol]: model.creditMultiplier } : {},
        contextWindow: model.contextWindow ?? null, reasoningEfforts: model.reasoningEfforts ?? null,
      }));
    },
  };
});
import {
  SESSIONPAGE_PLATFORM_CATALOG_CHANNEL,
  type PlatformModelCatalogResponse,
  type PlatformModelOption,
} from '@shared/core/agents/platform-model';
import type { LinkedIssue } from '@shared/core/linked-issue';
import type { HarnessCatalogState } from '@renderer/lib/stores/use-harness-model-catalog';
// 弹窗走真 store（不 mock）—— 这样「点了去登录之后到底开了哪个窗」是**真**走了一遍
// `wrapArgs`（先关当前窗、再回调）的读数，而不是我自己摆的一个假通道。
import { appState } from '@renderer/lib/stores/app-state';
import { modalStore } from '@renderer/lib/modal/modal-store';
import { buildInitialSession } from '../create-session-modal/build-create-session-params';
import { LibraryHostProvider, machineLibraryHost } from '@renderer/features/library/library-host';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { runInAction } from 'mobx';
import { followRendererSession, queryClient } from '@/lib/replica';
import { notifyManager } from '@tanstack/react-query';
// Deliver query results in the same task they resolve in, so a test's flush sees them.
notifyManager.setScheduler((callback) => callback());
import {
  InitialSessionField,
  resolvePlatformModel,
  terminalLegUnstartableForCreation,
  useInitialSessionState,
  type InitialSessionState,
} from './initial-session-section';
import { effortSourceFor, platformEffortFacts, resolveCreateEfforts, resolveEffortCatalog, resolveInitialEffort } from '@shared/core/agents/create-efforts';
import { SessionViewControl } from './session-view-control';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  /** Settings > Models 里存好的 API key 连接(`listCustomModels` 的读数)。 */
  customModels: [] as unknown[],
  createSession: vi.fn(),
  sendMessage: vi.fn(),
  sessionSnapshot: vi.fn(),
  archiveSession: vi.fn(async () => ({ archived: [], unreached: [] })),
  created: vi.fn(),
  setProviderOverride: vi.fn(),
  invoke: vi.fn(),
  refreshAuthStatus: vi.fn(async () => ({ success: true, data: { kind: 'unauthenticated' } })),
  /** 访达拖进来的那条真路径;粘贴进来的是空串(Chromium 给不出路径)。 */
  droppedPath: '',
  /** 放进会话文件夹那一步(P3):只在发首轮时由 placeAttachments 发起。 */
  placeFolderFile: vi.fn(async (file: File) => ({ itemId: `item-${file.name}`, name: file.name })),
  /** A first turn's files go with it (`holdTurnFile`): put in the folder as it is sent, ❌ before. */
  holdTurnFile: vi.fn((file: File, _where: unknown) => ({ itemId: `item-${file.name}`, name: file.name })),
  editorText: '',
  editorApi: {
    focus: vi.fn(),
    clear: vi.fn(),
    getText: vi.fn(() => mocks.editorText),
    setText: vi.fn((text: string) => {
      mocks.editorText = text;
    }),
    insertMention: vi.fn(),
    prependMention: vi.fn(),
    removeMention: vi.fn(),
    setMentionPending: vi.fn(),
  },
  lastChatComposerProps: null as unknown,
  /** What the field last handed the attachment preview dialog. */
  lastViewerProps: null as unknown,
  /** The person's own prompts, as the prompt library hook reads them. */
  promptLibrary: [] as Array<{ id: string; title: string; prompt: string }>,
  appPrompts: [] as Array<{ key: string; appName: string; title: string; prompt: string; otherTitles: string[] }>,
  promptOverrides: {},
  navigate: vi.fn(),
  toast: vi.fn(),
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));

vi.mock('@gugu/session-ui/react/components', () => ({
  // 底排渐进披露:这些用例验的是完整形态,所以这里恒回「还有地方」。
  // 收起形态另有真机取证;❌ 别在这里让它随档位变 —— 那会把两种形态混进同一批断言。
  useToolbarOutOfRoom: () => false,
  composerModelTriggerLabel: (label: string) => label,
  composerTriggerEffort: () => undefined,
  ChatComposer: (props: unknown) => {
    mocks.lastChatComposerProps = props;
    const { editorApiRef } = props as { editorApiRef?: React.Ref<PromptEditorRef> };
    if (typeof editorApiRef === 'function') {
      editorApiRef(mocks.editorApi as unknown as PromptEditorRef);
    } else if (editorApiRef) {
      editorApiRef.current = mocks.editorApi as unknown as PromptEditorRef;
    }
    return null;
  },
  // ⚠️ 这份 mock **整体替换**了那个入口,所以被测组件用到的每一个具名导出都得在这儿列出来 ——
  // 少一个不会让哪条断言变红,而是 render 期抛一条 unhandled error,整个文件的用例一起挂
  // (#5269 两次都撞在这儿:先是 formatAttachmentSize,后是附件预览这一格)。
  AttachmentViewerDialog: (props: unknown) => {
    mocks.lastViewerProps = props;
    return null;
  },
  readAttachmentPreviewText: async () => undefined,
}));

// 文案回 key + 插值，断言看得见「取的是哪条 key」；❌ 只回 key 会让「说的是哪个 agent」验不到（把 name 换成别人照样绿）。
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({
    locale: 'zh-CN',
    translate: (key: string, values?: Record<string, string>) =>
      values && Object.keys(values).length ? `${key}|${Object.values(values).join('|')}` : key,
  }),
}));

// 平台模型目录走 preload 桥的裸 channel(M 侧注册 handler),测试从这里驱动它的成败。
vi.mock('@renderer/lib/electron-api', () => ({
  electronApi: () => ({ invoke: mocks.invoke, getPathForFile: () => mocks.droppedPath }),
}));

vi.mock('@renderer/lib/agent-config/runtime-client', () => ({
  getAgentConfigRuntimeClient: async () => ({
    listCustomModels: async () => ({ success: true, data: mocks.customModels }),
    listConnections: async () => ({ success: true, data: [{ id: 'native', kind: 'native', name: 'CLI', current: true }] }),
    refreshAuthStatus: mocks.refreshAuthStatus,
  }),
}));

vi.mock('@renderer/lib/pty/terminal-image-injection', () => ({
  resolveDroppedFile: vi.fn(async (file: File) => `/tmp/${file.name}`),
}));

vi.mock('@renderer/features/sessions/acp/acp-chat-store', () => ({
  AcpChatStore: class {},
}));

vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { navigation: { viewParamsStore: {} } },
  sidebarStore: {},
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});

vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getGitRepositoryStore: vi.fn(),
  getProjectManagerStore: vi.fn(() => ({ projects: new Map() })),
  asMounted: vi.fn(() => undefined),
  getProjectStore: vi.fn(() => undefined),
  getProjectViewStore: vi.fn(() => undefined),
}));

vi.mock('@renderer/features/integrations/integration-icon', () => ({
  IntegrationIcon: () => null,
}));

vi.mock('@renderer/features/integrations/use-connected-issue-providers', () => ({
  useConnectedIssueProviders: () => ({
    connectedProviders: [],
    hasAnyIssueIntegration: false,
    isProviderUsable: () => false,
    isCheckingConnections: false,
  }),
}));

vi.mock('@renderer/features/library/prompts/use-prompt-library', () => ({
  usePromptLibrary: () => ({ value: mocks.promptLibrary, overrides: mocks.promptOverrides }),
}));
vi.mock('@renderer/features/apps/installed-apps', async (original) => ({
  ...(await original<object>()),
  peekInstalledApps: () => mocks.appPrompts.length ? { appPrompts: mocks.appPrompts } : null,
}));

vi.mock('@renderer/features/integrations/provider-logo', () => ({
  ProviderLogo: () => null,
}));

vi.mock('../context-bar/add-context-popover', () => ({
  AddContextPopover: () => null,
}));

// @@@task-fusion (#2802) — 组件现在也读安装状态(没装的 agent 那一行点了要能开装)。
// 这个测试不套 QueryClientProvider,所以和隔壁 use-agents 一样把它 mock 掉。
// Keep these references stable across rerenders so a newly allocated query result does not
// invalidate the memoized options.
const agentFixtureRef = vi.hoisted(() => ({
  current: undefined as unknown[] | undefined,
  installing: new Set<string>(),
}));
vi.mock('@renderer/lib/stores/use-agent-installation-statuses', () => ({
  useAgentInstallationStatuses: () => ({ install: vi.fn() }),
  useInstallingAgents: () => agentFixtureRef.installing,
  useAgentInstallProgress: () => null,
}));

vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useNavigate: () => ({ navigate: mocks.navigate }),
}));

// 模型清单已改为问 harness 自己（ACP `session/new` 的 configOptions[category=model]）。
// 这个测试同样不套 QueryClientProvider，所以和隔壁 use-agents 一样把它 mock 掉；回报的两条
// 与下面 fixture 里原本那两条等价，好让既有断言继续测它们本来在测的东西。
const READY_CATALOG = {
  kind: 'ready',
  models: [
    { id: 'claude-opus-4-8', name: 'Claude Opus 4.8' },
    { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' },
  ],
  selected: null,
  // 档位与原 fixture 里模型自带的 effortIds 等价 —— 少了它，「选平台模型时强度控件照在」
  // 那条断言就测不到东西了（会因为没有档位可显示而平凡通过）。
  efforts: [
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
  ],
  selectedEffort: 'high',
} satisfies HarnessCatalogState;

// 可改写：四态里只有 ready 有模型可选，另外三态要能在这里摆出来，否则「没装也不说为什么」
// 那个缺口（真机上抓到的）永远测不出。
const harnessCatalogRef = vi.hoisted(() => ({ current: null as unknown }));
/** The machine's own gate for the Gugu group, answered with its harness catalog (`agents.modelCatalog`'s `gugu`). */
const guguOfferRef = vi.hoisted(() => ({ current: { offered: true } as { offered: true } | { offered: false; reason: string } }));
/**
 * ⚠️ 参数是**真类型**,❌ 不是 `unknown`。
 *
 * 原来标 `unknown`,于是 2026-08-26 给 `auth-required` 加 `efforts`/`selectedEffort` 时,
 * 这里的旧形状 fixture 一声不吭地编过了,直到运行时 `state.efforts is not iterable` 才炸 ——
 * 一个本该由类型当场判死的漂移,变成了一条随机某个用例先撞上的红。
 */
function harnessCatalog(state: HarnessCatalogState) {
  harnessCatalogRef.current = state;
}

/** A re-read that failed over what was read: the agents list, the harness catalog (both stay drawn). */
const keptReadErrors = vi.hoisted(() => ({ agents: null as Error | null, catalog: null as Error | null }));
// Target capability queries have their own QueryClient-backed race tests.
// These creation tests supply the default catalog directly.
vi.mock('@renderer/lib/stores/use-target-model-catalog', () => ({
  useTargetModelCatalog: () => undefined,
}));

vi.mock('@renderer/lib/stores/use-harness-model-catalog', () => ({
  useHarnessModelCatalog: () => ({
    state: harnessCatalogRef.current,
    refreshFailed: keptReadErrors.catalog,
    isLoading: false,
    refresh: vi.fn(),
  }),
}));

// #4956 —— 自家默认这条路的凭据读数。默认 'unknown'(维持自家默认,与改动前一致);
// 要验凭据兜底的用例把它摆成 'uncredentialed'。同时收下入参,好断言问的是将要预选的那个模型。
const harnessCredentialRef = vi.hoisted(() => ({
  current: 'unknown' as 'credentialed' | 'uncredentialed' | 'unknown',
  lastArgs: null as { providerId: string | null | undefined; modelId: string | null | undefined } | null,
  refresh: undefined as unknown,
}));
vi.mock('@renderer/lib/stores/use-harness-model-credential', () => ({
  useHarnessModelCredential: (
    providerId: string | null | undefined,
    modelId: string | null | undefined
  ) => {
    harnessCredentialRef.lastArgs = { providerId, modelId };
    // 与真 hook 同一口径:没有 modelId 就没有读数 —— 恒 unknown。
    return modelId ? harnessCredentialRef.current : 'unknown';
  },
}));

vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({
    state: 'value', stale: false, error: keptReadErrors.agents,
    value: (agentFixtureRef.current ??= [
      {
        id: 'claude',
        installOptions: [],
        name: 'Claude Code',
        // @@@task-fusion (#2802) — `status` 是 AgentPayload 的必填字段。vi.mock 的工厂不走
        // 类型检查,这份 fixture 从前漏了它。#6101 起 composer 分组读的是四态 `reading`
        // (去装 / 去修 / 重新选一份是三件不同的事),两格都要带。
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'supported' },
          // 声明了只读档才会有只读选项 —— claude 真实声明的就是这一份(`default` 是它的只读档)。
          autoApprove: {
            kind: 'supported',
            modes: {
              'read-only': { id: 'default', aliases: ['plan', 'dontAsk'] },
              edit: { id: 'acceptEdits' },
              'full-access': { id: 'bypassPermissions' },
            },
          },
          models: {
            kind: 'selectable',
            defaultModelId: 'claude-opus-4-8',
            modelOptions: {
              'claude-opus-4-8': { name: 'Claude Opus 4.8', effortIds: ['low', 'high'] },
              'claude-sonnet-5': { name: 'Claude Sonnet 5', effortIds: ['low', 'high'] },
            },
          },
          // 强度档位:composer 拿活目录给的 id 来这里查文案 —— 用来验「换模型来源不影响档位」。
          effort: {
            kind: 'selectable',
            effortOptions: { low: { name: '轻度' }, high: { name: '重度' } },
          },
          sessionpage: {
            'acp': { identity: 'addressable', messageTransport: 'router' },
            'tui': { identity: 'addressable', messageTransport: 'router' },
          },
        },
      },
      {
        id: 'cursor',
        name: 'Cursor',
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'none' },
          autoApprove: { kind: 'none' },
          models: { kind: 'none' },
          effort: { kind: 'none' },
          sessionpage: {
            'tui': { identity: 'addressable', messageTransport: 'local-session' },
          },
        },
      },
      {
        // 登录可选的那一类:catalog 说 auth-required,但咕咕的模型照样能跑(vendorAccount
        // not-required)。Kimi 的 tui 身份腿保留在 descriptor 中,但 inbound:none 使它
        // 不可作为聊天页首句腿; renderer 应回退到 acp。
        id: 'kimi',
        name: 'Kimi',
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'supported' },
          autoApprove: { kind: 'none' },
          models: { kind: 'none' },
          effort: { kind: 'none' },
          vendorAccount: { kind: 'not-required', evidence: '只给 KIMI_MODEL_* 一族就跑得起来' },
          modelProtocols: ['openai-chat-completions'],
          auth: {
            kind: 'supported',
            methods: [
              {
                kind: 'cli-login',
                id: 'kimi-login',
                name: 'Login with Kimi account',
                args: ['login'],
                description: 'Runs `kimi login`: a device-code sign-in…',
              },
            ],
          },
          sessionpage: {
            'acp': { identity: 'addressable', messageTransport: 'router' },
            'tui': { identity: 'addressable', messageTransport: 'local-session', inbound: 'none' },
          },
        },
      },
      {
        // 强制登录那一类:没有厂商账号什么都跑不起来(qoder 就是 P0 里唯一一家)。
        id: 'qoder',
        name: 'Qoder CLI',
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'supported' },
          autoApprove: { kind: 'none' },
          models: { kind: 'none' },
          effort: { kind: 'none' },
          vendorAccount: { kind: 'required', evidence: '两条 BYOK 路都撞墙' },
          auth: {
            kind: 'supported',
            methods: [
              {
                kind: 'cli-login',
                id: 'qoder-login',
                name: 'Sign in to Qoder',
                args: ['login'],
                description: 'Runs `qodercli login`: opens your browser…',
              },
            ],
          },
          sessionpage: {},
        },
      },
      {
        // 强制登录、但**没有**命令行登录方式可声明的那一类 —— 阴性对照:
        // 「去登录」这个按钮只有在真能打开登录终端时才该出现。
        id: 'nologin',
        name: 'No Login CLI',
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'supported' },
          autoApprove: { kind: 'none' },
          models: { kind: 'none' },
          effort: { kind: 'none' },
          vendorAccount: { kind: 'required', evidence: '给足三方 key 也起不来' },
          auth: { kind: 'none' },
          sessionpage: {},
        },
      },
      {
        // 能自动批准,但**没有**只读档 —— 大多数 harness 就是这样(argv 上只有一个
        // auto-approve 开关)。用来验「不给它摆一个不生效的只读档」。
        id: 'droid',
        name: 'Droid',
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'none' },
          autoApprove: { kind: 'supported' },
          models: { kind: 'none' },
          effort: { kind: 'none' },
          sessionpage: {
            'tui': { identity: 'addressable', messageTransport: 'local-session' },
          },
        },
      },
      {
        // Kimi exposes both rows, but its tui row is not inbound-capable. The renderer must
        // therefore select ACP even when the stored Chat UI preference is off.
        id: 'opencode',
        name: 'OpenCode',
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'supported' },
          autoApprove: { kind: 'none' },
          models: { kind: 'none' },
          effort: {
            kind: 'selectable',
            effortOptions: {
              low: { name: 'low' },
              medium: { name: 'medium' },
              high: { name: 'high' },
            },
          },
          sessionpage: {
            'acp': { identity: 'addressable', messageTransport: 'router' },
          },
        },
      },
    ]),
  }),
}));

const GLM: PlatformModelOption = {
  id: 'glm-5.2',
  displayName: 'GLM 5.2',
  protocol: 'anthropic-messages',
  creditMultiplier: 0.7,
  contextWindow: 200_000,
  reasoningEfforts: ['low', 'high', 'max'],
  requiresMembership: false,
  hidden: false,
};

/** 倍率取不到的条目:UI 省掉数字,但仍要说清它按积分计费。 */
const QWEN_NO_MULTIPLIER: PlatformModelOption = {
  id: 'qwen-3-max',
  displayName: 'Qwen 3 Max',
  protocol: 'openai-responses',
  creditMultiplier: null,
  contextWindow: null,
  reasoningEfforts: null,
  requiresMembership: false,
  hidden: false,
};

/** 免费档用不了的会员模型(#7056):目录照列、标 `requires_membership`,下拉不列。 */
const OPUS_MEMBERS_ONLY: PlatformModelOption = {
  id: 'claude-opus-5-5',
  displayName: 'Claude Opus 5.5',
  protocol: 'anthropic-messages',
  creditMultiplier: 12.5,
  contextWindow: 1_000_000,
  reasoningEfforts: ['low', 'high', 'max'],
  requiresMembership: true,
  hidden: false,
};

/** 他在设置「模型」页关掉的那一条(#7056):目录照列、标 `hidden`,下拉不列。 */
const GLM_HIDDEN: PlatformModelOption = { ...GLM, id: 'glm-5.3', displayName: 'GLM 5.3', hidden: true };

function platformCatalog(response: PlatformModelCatalogResponse) {
  mocks.invoke.mockImplementation((channel: string) =>
    channel === SESSIONPAGE_PLATFORM_CATALOG_CHANNEL
      ? Promise.resolve(response)
      : Promise.reject(new Error(`unexpected channel ${channel}`))
  );
}

vi.mock('@renderer/lib/ipc', () => {
  const mod = {
  events: {
    on: vi.fn(() => () => {}),
  },
  rpc: {
    // The Gugu group's gate is the machine's answer, read with its harness catalog.
    agents: { modelCatalog: async () => ({ state: harnessCatalogRef.current, refreshing: false, gugu: guguOfferRef.current }) },
    sessions: { sendMessage: mocks.sendMessage },
    sessionTimeline: { sessionStart: async () => ({ ok: true }), sessionSnapshot: mocks.sessionSnapshot },
    issues: {
      searchIssues: vi.fn(),
      getIssueContext: vi.fn(),
    },
  },
  };
  // #6264 一套工作台:按机器路由的那几个口,替身里都落到本机这一份。
  return {
    rpcOn: () => mod.rpc,
    // 平台模型目录那一问经宿主通道走(本机 = electronApi().invoke)。
    invokeOnMachine: (_machine: string | null, channel: string, ...args: unknown[]) => mocks.invoke(channel, ...args),
    onMachineEvent: () => () => {},
    ...mod,
  };
});

vi.mock('@/lib/attachmentsEndpoint', () => ({ placeFolderFile: mocks.placeFolderFile }));
/** What this computer still has to send, by session, and whether that can be told. */
const outbox = vi.hoisted(() => ({ available: true, waiting: [] as string[] }));
vi.mock('@/lib/outbox/kinds/sessionInput', () => ({ enqueueSessionInput: mocks.sendMessage, holdTurnFile: mocks.holdTurnFile,
  sessionInputOutboxAvailable: () => outbox.available,
  queuedSessionInputs: (sessionId: string) => outbox.available ? outbox.waiting.filter((id) => id === sessionId).map((id) => ({ id: 'waiting', sessionId: id })) : [] }));

vi.mock('@renderer/utils/logger', () => ({
  log: { warn: vi.fn(), error: vi.fn() },
}));

// 新建会话的记忆在应用设置 `newSessionMemory`(这台设备一份,主进程的 spawnAgent 读同一份 —— L11 复核 58)。
// 替身:一份内存里的设置,update 合并、读的那一格跟着重画 —— 与 useAppSettingsKey 同一个形状。
const settingsStore = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let values: Record<string, unknown> = {};
  return {
    get: (key: string) => values[key],
    set: (key: string, value: unknown) => { values = { ...values, [key]: value }; listeners.forEach((listener) => listener()); },
    /** A write that fails: the next updateAsync rejects with it (the settings store unavailable). */
    failure: null as Error | null,
    reset: () => { values = {}; },
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
});
vi.mock('@renderer/features/settings/use-app-settings-key', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useAppSettingsKey: (key: string) => ({
      settings: ((value: unknown) => value === undefined ? { state: 'unknown' } : { state: 'value', value: { value, defaults: value, overrides: {} }, stale: false, error: null })(
        useSyncExternalStore(settingsStore.subscribe, () => settingsStore.get(key))),
      update: (partial: Record<string, unknown>) => settingsStore.set(key, { ...((settingsStore.get(key) as object | undefined) ?? {}), ...partial }),
      updateAsync: async (partial: Record<string, unknown>) => {
        if (settingsStore.failure) throw settingsStore.failure;
        settingsStore.set(key, { ...((settingsStore.get(key) as object | undefined) ?? {}), ...partial });
      },
    }),
  };
});
// 新任务框给不给「终端 | 通用」跟本机开关(应用设置 terminal.enabled)走:同一份内存设置里的 `terminal`。
vi.mock('@renderer/features/settings/use-terminal-enabled', async (original) => {
  const { useSyncExternalStore } = await import('react');
  return {
    ...await original<object>(),
    useTerminalEnabled: () => ({ state: 'value', stale: false, error: null,
      value: useSyncExternalStore(settingsStore.subscribe, () => (settingsStore.get('terminal') as { enabled?: boolean | null } | undefined)?.enabled === true) }),
  };
});
const EMPTY_MEMORY = { lastPicked: null, lastStarted: null, sessionView: 'code' as const };
/** What the box remembers, as a person who started it chose it unless the record says otherwise. */
function remember(lastStarted: Record<string, unknown>) {
  settingsStore.set('newSessionMemory', { ...EMPTY_MEMORY, ...(settingsStore.get('newSessionMemory') as object | undefined), lastStarted: { providerChosenByUser: true, ...lastStarted } });
}
const remembered = () => settingsStore.get('newSessionMemory') as { lastPicked: string | null; lastStarted: Record<string, unknown> | null; sessionView: string } | undefined;

// 那两条短时提示（读不到目录的原因 / 未登录但咕咕模型可用）走 toast —— 要断言「它带没带一条
// 去登录的路」，就得把 toast 收下来。❌ 不留真 sonner：它的 action 只活在 DOM 里，读不回来。
vi.mock('@/lib/notices', () => ({ notify: mocks.notify, dismissNotice: mocks.dismissNotice }));

vi.mock('@renderer/lib/hooks/use-toast', () => ({
  toast: mocks.toast,
  useToast: () => ({ toast: mocks.toast }),
}));

/**
 * `noProviderSelected` = #5740 那个合法空态:本机一个可用 agent 都没有(或装了多家而定不出
 * 默认),composer 停在「还没选」。它不是错误,所以 `error` 仍是 null —— 判据靠 `providerId`。
 */
const effectiveProviderRef = vi.hoisted(() => ({ noProviderSelected: false }));

vi.mock('@renderer/features/sessions/use-effective-provider', () => ({
  // 真函数的解析顺序是「这一次的显式选择 → 上次启动过的那家 → …」;记忆自 #5973 起单独一格传进来,
  // 替身也得照这个顺序答,否则「上次用的是 pi」在这里会被答成 claude。
  useEffectiveProvider: (
    initialOverride?: string,
    _sessionpageSurface?: string,
    rememberedProviderId?: string | null
  ) => {
    const [picked, setPicked] = React.useState<string | null>(null);
    const providerOverride = picked ?? initialOverride ?? null;
    return {
      providerId: effectiveProviderRef.noProviderSelected
        ? null
        : (providerOverride ?? rememberedProviderId ?? 'claude'),
      providerOverride,
      setProviderOverride: (id: string | null) => { mocks.setProviderOverride(id); setPicked(id); },
      createDisabled: effectiveProviderRef.noProviderSelected,
      chosenByUser: true,
      known: true,
    };
  },
}));

type InitialSessionOptions = Parameters<typeof useInitialSessionState>[3];

let latestState: InitialSessionState | undefined;

function Probe({
  autoApproveByDefault = false,
  projectId,
  options,
}: {
  autoApproveByDefault?: boolean;
  projectId: string;
  options?: InitialSessionOptions;
}) {
  latestState = useInitialSessionState(
    projectId,
    undefined,
    autoApproveByDefault,
    options
  );
  return null;
}

let latestCreation: ReturnType<typeof useCreateSessionCallback> | undefined;
const creationState = {
  isValid: true, linkedType: null, linkedIssue: null,
  sessionName: { effectiveSessionName: 'fixture-task' },
  workspaceConfig: { resolvedConfig: { version: '2' } },
} as unknown as CreateSessionState;
const CreationProbe = observer(function CreationProbe({ draftKey, local = false, agentCardChatId = 'chat-1' }: { draftKey: string; local?: boolean; agentCardChatId?: string }) {
  const draft = React.useMemo(() => composerDrafts.forKey?.(draftKey), [draftKey]);
  const state = useInitialSessionState('project-1', undefined, false, {
    resetPromptOnProjectChange: false,
    initialPrompt: draft ? undefined : composerDrafts.get(draftKey),
    draft,
  });
  state.promptCapability = local ? undefined : { kind: 'none', startupDelivery: 'startup-prompt' };
  // PromptEditor.setText emits onChange even for a programmatic state synchronization.
  React.useEffect(() => state.setPrompt(state.prompt), [state.prompt, state.setPrompt]);
  latestState = state;
  latestCreation = useCreateSessionCallback({
    selectedProjectId: 'project-1', state: creationState, initialSession: state,
    navigate: mocks.navigate, onClose: () => {}, onCreated: mocks.created, agentCardChatId,
  });
  return React.createElement(React.Fragment, null,
    React.createElement('textarea', { value: state.prompt, readOnly: true, 'data-draft-input': true }),
    React.createElement('button', { disabled: !latestCreation.canCreate, onClick: latestCreation.handleCreateSession }, 'Send'),
    React.createElement('span', { 'data-files': true }, state.attachments.map(chip => chip.name).join(',')),
    React.createElement('span', { role: 'alert' }, JSON.stringify(latestCreation.deliveryError)),
  );
});

function FieldProbe({
  linkedIssue,
  includeIssueContextByDefault = false,
  placeholder,
  enableMentions,
  provider,
  fieldProps,
  stateOverrides,
  options,
}: {
  linkedIssue?: LinkedIssue;
  includeIssueContextByDefault?: boolean;
  placeholder?: string;
  enableMentions?: boolean;
  /** 换一家 harness 来渲染 —— 登录那条链只在具体某一家身上才成立。 */
  provider?: string;
  /** The field's other props (verb, inline send, attachments, the permission toggle), passed as given. */
  fieldProps?: Partial<Omit<React.ComponentProps<typeof InitialSessionField>, 'state'>>;
  /** Replaces part of what the field reads from the state, for a field branch the hook reaches only through a heavy setup. */
  stateOverrides?: Partial<InitialSessionState>;
  options?: InitialSessionOptions;
}) {
  const state = useInitialSessionState(
    'project-1',
    provider as Parameters<typeof useInitialSessionState>[1],
    undefined, options,
  );
  latestState = state;
  return React.createElement(InitialSessionField, {
    state: stateOverrides ? { ...state, ...stateOverrides } : state,
    linkedIssue,
    includeIssueContextByDefault,
    enableMentions,
    placeholder,
    ...fieldProps,
  });
}

function chatComposerProps(): ChatComposerProps {
  if (!mocks.lastChatComposerProps) {
    throw new Error('ChatComposer was not rendered');
  }
  return mocks.lastChatComposerProps as ChatComposerProps;
}

/**
 * toolbarExtra 里最终出现的文字。
 *
 * ❌ 不用 `expect(toolbarExtra).toBeTruthy()`：那排里还挂着 Chat UI 开关，它本身就让整块非空 ——
 * 提示丢了照样绿。要断言的是「这句话在不在」，就得把节点真渲出来读文字。
 */
function noticeText(): string { return mocks.notify.mock.calls.map(([notice]) => notice.title ?? '').join('\n'); }

function toolbarText(): string {
  const host = document.createElement('div');
  const localRoot = createRoot(host);
  act(() => {
    localRoot.render(chatComposerProps().toolbarExtra as React.ReactNode);
  });
  const text = host.textContent ?? '';
  act(() => localRoot.unmount());
  return text;
}

/**
 * 工具栏那一排里,有没有哪个按钮点下去会打开登录终端。
 *
 * ⚠️ 为什么不直接断言那句「去登录」文案不出现:那个词表键(`harnessCatalog.signInAction`)
 * 已经随按钮一起删掉,系统**根本不会再吐这个词** —— 断言一个不存在的词不出现永远为真,
 * 是个恒绿的假守卫,谁把按钮加回来它也不会红(那时用的多半还是另一个新键)。
 * ⇒ 断言**行为**:这一排里不存在任何通向登录的路。
 */
function toolbarOpensSignIn(): boolean {
  const host = document.createElement('div');
  const localRoot = createRoot(host);
  act(() => {
    localRoot.render(chatComposerProps().toolbarExtra as React.ReactNode);
  });
  let opened = false;
  for (const button of Array.from(host.querySelectorAll('button'))) {
    act(() => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    if (modalStore.activeModalId === 'agentSignInModal') {
      opened = true;
      break;
    }
  }
  act(() => localRoot.unmount());
  return opened;
}

// #6447 —— 一条会话能选的推理档 = 这条调用链路真正兑现的档。平台模型的档由**该模型**在目录里认的那一组
// 与 harness 的清单取交集(网关对推理档是直通,上游各自校验);新建页(本组件)与会话内共用同一个 resolver。
describe('initial thinking choice', () => {
  it('selects medium for a new choice only if the model offers it', () => {
    const supported = { options: { medium: { name: 'Medium' }, high: { name: 'High' } }, defaultId: null };
    expect(resolveInitialEffort(supported, undefined)).toBe('medium');
    expect(resolveInitialEffort(supported, 'high')).toBe('high');
    expect(resolveInitialEffort(supported, 'default')).toBeNull();
    expect(resolveInitialEffort(supported, null)).toBeNull();
    expect(resolveInitialEffort({ options: { high: { name: 'High' } }, defaultId: null }, undefined)).toBeNull();
  });

  it('uses the new model default for an unsupported choice and leaves an unset choice to the harness', () => {
    const supported = { options: { high: { name: 'High' } }, defaultId: 'high' };
    expect(resolveInitialEffort(supported, 'max')).toBe('high');
    expect(resolveInitialEffort(supported, undefined)).toBeNull();
  });

  it('does not arm any level for a model without thinking', () => {
    expect(resolveInitialEffort(null, undefined)).toBeNull();
    expect(resolveInitialEffort(null, 'medium')).toBeNull();
  });
});

describe('推理档目录:平台模型按模型取交集 (#6447)', () => {
  const six = {
    low: { name: 'Low' }, medium: { name: 'Medium' }, high: { name: 'High' },
    xhigh: { name: 'Extra high' }, max: { name: 'Max' }, ultra: { name: 'Ultra' },
  };
  const pick = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, six[id as keyof typeof six]]));
  // 目录里的真实取值(这两个模型的模型规格,人在中台填)。
  const GLM_53 = { reasoningEfforts: ['low', 'high', 'max'] };
  const CLAUDE_OPUS_5 = { reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
  const create = {
    effortCapability: { kind: 'selectable' as const, effortOptions: six },
    staticModelsCapability: { kind: 'none' as const },
    model: null,
    leg: 'acp' as const,
  };
  // 本机探针说的是用户自家默认模型:两档、当前 high。
  const probe = {
    kind: 'ready' as const, models: [], selected: null,
    efforts: [{ id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
    selectedEffort: 'high',
  };

  it('新建页:插件声明的六档按该模型收窄 —— GLM 只剩 low/high/max,不借自家探针的清单与默认档', () => {
    expect(resolveCreateEfforts({ ...create, state: probe, platformModel: GLM_53 }))
      .toEqual({ options: pick(['low', 'high', 'max']), defaultId: null });
  });

  it('GPT/Claude 这类到 max 的模型:xhigh / max 照样可选(#6199 的全局三档表曾把它们砍掉)', () => {
    expect(resolveCreateEfforts({ ...create, state: probe, platformModel: CLAUDE_OPUS_5 })?.options)
      .toEqual(pick(['low', 'medium', 'high', 'xhigh', 'max']));
  });

  it('harness 自己的档(codex 的 ultra)不在任何模型的目录里 ⇒ 平台模型上不出现', () => {
    const options = resolveCreateEfforts({ ...create, state: probe, platformModel: CLAUDE_OPUS_5 })?.options ?? {};
    expect(Object.keys(options)).not.toContain('ultra');
  });

  it('会话内:活清单 ∩ 该模型;模型不认的当前档不当默认', () => {
    const live = { options: six, defaultId: 'xhigh' };
    expect(resolveEffortCatalog({ options: six, defaultId: null }, live, 'platform', GLM_53.reasoningEfforts))
      .toEqual({ options: pick(['low', 'high', 'max']), defaultId: null });
    expect(resolveEffortCatalog(null, { options: six, defaultId: 'high' }, 'platform', GLM_53.reasoningEfforts))
      .toEqual({ options: pick(['low', 'high', 'max']), defaultId: 'high' });
  });

  it('会话内保留 harness 的 default 复位项,具体档仍按平台模型取交集', () => {
    const reset = { name: 'Default' };
    const live = { options: { default: reset, ...six }, defaultId: 'default' };
    expect(resolveEffortCatalog(null, live, 'platform', GLM_53.reasoningEfforts))
      .toEqual({ options: { default: reset, ...pick(['low', 'high', 'max']) }, defaultId: 'default' });
    expect(resolveEffortCatalog(null, { options: six, defaultId: null }, 'platform', GLM_53.reasoningEfforts))
      .toEqual({ options: pick(['low', 'high', 'max']), defaultId: null });
  });

  it('目录没有这条事实(null)或说没有这根轴(`[]`)⇒ 这个模型不画推理档,❌ 不拿一张全局表补', () => {
    expect(resolveCreateEfforts({ ...create, state: probe, platformModel: { reasoningEfforts: null } })).toBeNull();
    expect(resolveCreateEfforts({ ...create, state: probe, platformModel: { reasoningEfforts: [] } })).toBeNull();
    expect(resolveEffortCatalog(null, { options: six, defaultId: 'high' }, 'platform', null)).toBeNull();
  });

  it('platformEffortFacts:按 id 从目录条目取;没选平台模型 = null,目录里查不到 = 档位 null', () => {
    const models = [{ id: 'glm-5.3', reasoningEfforts: GLM_53.reasoningEfforts }];
    expect(platformEffortFacts('glm-5.3', models)).toEqual(GLM_53);
    expect(platformEffortFacts('gone', models)).toEqual({ reasoningEfforts: null });
    expect(platformEffortFacts(null, models)).toBeNull();
  });

  it('声明了送不到网关的腿:平台模型那一格没有推理档;另一条腿与自有 key 不受影响', () => {
    const capability = { ...create.effortCapability, platformUndeliveredOn: ['acp' as const] };
    expect(effortSourceFor(true, capability, 'acp')).toBe('platform-undelivered');
    expect(resolveCreateEfforts({ ...create, effortCapability: capability, state: { kind: 'unsupported' }, platformModel: GLM_53 })).toBeNull();
    expect(resolveCreateEfforts({ ...create, effortCapability: capability, state: { kind: 'unsupported' }, platformModel: GLM_53, leg: 'tui' })?.options)
      .toEqual(pick(['low', 'high', 'max']));
  });

  it('[对照] 自有 key 的模型:harness 的整张目录原样', () => {
    expect(resolveCreateEfforts({ ...create, state: { kind: 'unsupported' }, platformModel: null })?.options).toEqual(six);
  });
});

describe('useInitialSessionState', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    queryClient.clear();
    followRendererSession('SIGNED_IN', 'fixture-owner');
    latestState = undefined;
    mocks.droppedPath = '';
    mocks.customModels = [];
    harnessCatalog(READY_CATALOG);
    harnessCredentialRef.current = 'unknown';
    harnessCredentialRef.lastArgs = null;
    harnessCredentialRef.refresh = undefined;
    // 同上:空态是用例自己拨上去的,不还原就会漏给后面每一条。
    effectiveProviderRef.noProviderSelected = false;
    mocks.editorText = '';
    mocks.lastChatComposerProps = null;
    mocks.navigate.mockReset();
    // 默认:主进程没有这个 handler(M 侧尚未接线,或用户没登录)——目录取不到,分组缺席。
    mocks.invoke.mockRejectedValue(new Error('No handler registered'));

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost',
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('localStorage', dom.window.localStorage);
    dom.window.localStorage.clear();
    settingsStore.reset();

    container = dom.window.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    // modalStore 是**进程级单例**:不清,上一条用例开的窗会活到下一条,
    // 于是「开了 agentSignInModal」可能是上一条留下的 —— 一条读上一次读数的断言。
    modalStore.closeModal();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    dom.window.close();
    runInAction(() => remoteHostsStore.hosts.clear());
  });

  async function renderProbe(
    projectId: string,
    options?: InitialSessionOptions,
    autoApproveByDefault = false
  ) {
    await act(async () => {
      root.render(React.createElement(Probe, { autoApproveByDefault, projectId, options }));
    });
  }

  it('opens a new own-provider session without starting a sign-in probe for the cost hint', async () => {
    await renderProbe('project-1');
    expect(latestState?.provider).toBe('claude');
    expect(latestState?.platformModel).toBeNull();
    expect(latestState?.autoReviewCostSource).toBe('unknown');
    expect(mocks.refreshAuthStatus).not.toHaveBeenCalled();
  });

  async function setPrompt(prompt: string) {
    await act(async () => {
      latestState?.setPrompt(prompt);
    });
  }

  async function renderCreation(draftKey: string, local = false, agentCardChatId?: string) {
    await act(async () => root.render(React.createElement(CreationProbe, { draftKey, local, agentCardChatId })));
  }
  async function remountCreation(draftKey: string, local = false) {
    await act(async () => root.render(null));
    await renderCreation(draftKey, local);
  }
  function deferCreation() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    mocks.createSession.mockReset();
    mocks.sendMessage.mockReset().mockResolvedValue({ status: 'queued' });
    mocks.created.mockReset();
    mocks.createSession.mockImplementationOnce(() => new Promise<void>((yes, no) => { resolve = yes; reject = no; }));
    return { resolve: () => resolve(), reject: () => reject(new Error('fixture-create-failed')) };
  }

  it('a remounted creation stays empty and cannot submit the in-flight first turn twice', async () => {
    const key = 'remount-empty';
    composerDrafts.set(key, 'submitted first turn');
    const pending = deferCreation();
    await renderCreation(key);
    await act(async () => latestState?.enqueueAttachments([new File(['original'], 'original.txt')]));
    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledOnce();
    await remountCreation(key);
    expect(container.querySelector('textarea')?.value).toBe('');
    expect(latestState?.attachments).toEqual([]);
    expect(container.querySelector('button')?.disabled).toBe(true);
    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledOnce();
    await act(async () => pending.resolve());
    expect(container.querySelector('textarea')?.value).toBe('');
    expect(composerDrafts.get(key)).toBe('');
    expect(mocks.created).toHaveBeenCalledOnce();
  });

  it('a successful old instance retains the newer mounted text and file draft', async () => {
    const key = 'remount-new-input';
    composerDrafts.set(key, 'submitted first turn');
    const pending = deferCreation();
    await renderCreation(key);
    await act(async () => latestCreation?.handleCreateSession());
    await remountCreation(key);
    await act(async () => latestState?.setPrompt('newer input'));
    const file = new File(['new bytes'], 'new.txt');
    await act(async () => latestState?.enqueueAttachments([file]));
    await act(async () => pending.resolve());
    expect(container.querySelector('textarea')?.value).toBe('newer input');
    expect(composerDrafts.get(key)).toBe('newer input');
    expect(latestState?.pendingAttachmentFiles()).toEqual([expect.objectContaining({ file })]);
    expect(mocks.created).toHaveBeenCalledOnce();
    expect(mocks.createSession).toHaveBeenCalledOnce();
  });

  it('a moved in-flight draft keeps its lock and returns both captions after unmounted failure', async () => {
    const key = 'moving-creation';
    const destination = 'moving-destination';
    composerDrafts.set(key, 'original');
    composerDrafts.set(destination, '');
    const pending = deferCreation();
    await renderCreation(key);
    await act(async () => latestCreation?.handleCreateSession());
    await act(async () => composerDrafts.moveToEmpty(key, destination));
    await remountCreation(destination);
    await act(async () => latestState?.setPrompt('new words'));
    expect(latestCreation?.canCreate).toBe(false);
    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledOnce();
    await act(async () => pending.reject());
    expect(container.querySelector('textarea')?.value).toBe('original\nnew words');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('fixture-create-failed');
    expect(latestCreation?.canCreate).toBe(true);
    await act(async () => latestState?.setPrompt('edited after failure'));
    expect(latestCreation?.deliveryError).toBeNull();
  });

  it('a remounted sender cannot create a second task even if send is invoked directly', async () => {
    const key = 'remount-duplicate';
    composerDrafts.set(key, 'one task');
    const pending = deferCreation();
    await renderCreation(key);
    await act(async () => latestCreation?.handleCreateSession());
    await remountCreation(key);
    await act(async () => latestState?.setPrompt('next task draft'));
    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledOnce();
    await act(async () => pending.resolve());
  });

  it('pre-create failure returns submitted files before newer files without revoking the submitted preview', async () => {
    const key = 'remount-file-failure';
    composerDrafts.set(key, 'original caption');
    const pending = deferCreation();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await renderCreation(key);
    const original = new File(['original'], 'original.png', { type: 'image/png' });
    await act(async () => latestState?.enqueueAttachments([original]));
    const preview = latestState?.attachments[0]?.previewUrl;
    await act(async () => latestCreation?.handleCreateSession());
    await remountCreation(key);
    expect(container.querySelector('[data-files]')?.textContent).toBe('');
    expect(revoke).not.toHaveBeenCalledWith(preview);
    await act(async () => latestState?.setPrompt('new caption'));
    const newer = new File(['new'], 'new.txt');
    await act(async () => latestState?.enqueueAttachments([newer]));
    await act(async () => pending.reject());
    expect(container.querySelector('textarea')?.value).toBe('original caption\nnew caption');
    expect(latestState?.pendingAttachmentFiles().map(({ file }) => file)).toEqual([original, newer]);
    expect(latestState?.attachments.map(({ name }) => name)).toEqual(['original.png', 'new.txt']);
    expect(revoke).not.toHaveBeenCalledWith(preview);
    await act(async () => latestState?.setAttachments([]));
    expect(revoke).toHaveBeenCalledWith(preview);
    revoke.mockRestore();
  });

  it('a first message that did not go returns to the box with its file; a remounted send makes another agent once', async () => {
    const key = 'remount-local-retry';
    composerDrafts.set(key, 'original caption');
    const pending = deferCreation();
    mocks.sendMessage.mockRejectedValueOnce(new Error('fixture-send-failed'));
    await renderCreation(key, true);
    await act(async () => latestState?.enqueueAttachments([new File(['original'], 'original.txt')]));
    await act(async () => latestCreation?.handleCreateSession());
    await remountCreation(key, true);
    await act(async () => latestState?.setPrompt('new caption'));
    await act(async () => pending.resolve());
    expect(latestState?.prompt).toBe('original caption\nnew caption');
    expect(latestState?.attachments.map(({ name }) => name)).toEqual(['original.txt']);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('fixture-send-failed');
    await remountCreation(key, true);
    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage.mock.calls.map(([message]) => message.text)).toEqual(['original caption', 'original caption\nnew caption'].map((words) => `${words}\n\n[original.txt](gugu-file://item-original.txt)`));
    expect(latestState?.prompt).toBe('');
    expect(mocks.created).toHaveBeenCalledOnce();
  });

  it('a lone attachment that did not go is sent with the text added since, to another agent', async () => {
    const key = 'attachment-only-retry';
    composerDrafts.set(key, '');
    const pending = deferCreation();
    mocks.sendMessage.mockRejectedValueOnce(new Error('fixture-send-failed'));
    await renderCreation(key, true);
    await act(async () => latestState?.enqueueAttachments([new File(['image'], 'image.png', { type: 'image/png' })]));
    await act(async () => latestCreation?.handleCreateSession());
    await act(async () => pending.resolve());
    expect(latestState?.prompt).toBe('');
    expect(latestState?.attachments.map(({ name }) => name)).toEqual(['image.png']);
    await remountCreation(key, true);
    await act(async () => latestState?.setPrompt('retry this image'));
    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage.mock.calls[1]?.[0].sessionId).not.toBe(mocks.sendMessage.mock.calls[0]?.[0].sessionId);
    expect(mocks.sendMessage.mock.calls[1]?.[0].text).toBe('retry this image\n\n[image.png](gugu-file://item-image.png)');
    expect(latestState?.prompt).toBe('');
  });

  /** placeFolderFile as the fixture has it, except that the named file fails the first time it is placed. */
  function failFirstPlacementOf(name: string) {
    const place = mocks.placeFolderFile.getMockImplementation()!;
    let fail = true;
    mocks.placeFolderFile.mockImplementation(async (file: File) => {
      if (file.name === name && fail) { fail = false; throw new Error('fixture-place-failed'); }
      return place(file);
    });
    return () => mocks.placeFolderFile.mockImplementation(place);
  }
  /** Each placement as [file name, chat id], in the order they were asked for. */
  const placedInto = () => mocks.placeFolderFile.mock.calls.map((call) => {
    const [file, to] = call as unknown as [File, { chatId: string }];
    return [file.name, to.chatId];
  });
  const cardTurnText = () => mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession.initialQueue[0].text;
  const bothFiles = '[first.txt](gugu-file://item-first.txt)\n[second.txt](gugu-file://item-second.txt)';

  it('a first turn\'s files go with it into its new session, held here, ❌ put in the folder before it is sent', async () => {
    const key = 'first-turn-held-files';
    composerDrafts.set(key, 'two files');
    const pending = deferCreation();
    mocks.holdTurnFile.mockClear(); mocks.placeFolderFile.mockClear();
    await renderCreation(key, true);
    const first = new File(['first'], 'first.txt');
    const second = new File(['second'], 'second.txt');
    await act(async () => latestState?.enqueueAttachments([first, second]));
    await act(async () => latestCreation?.handleCreateSession());
    await act(async () => pending.resolve());
    expect(mocks.placeFolderFile).not.toHaveBeenCalled();
    // Held when submitted (its agent's folder is named when it is sent), so the opened session draws them at once.
    expect(mocks.holdTurnFile.mock.calls.map(([file, where]) => [file, where])).toEqual([[first, {}], [second, {}]]);
    expect(mocks.sendMessage).toHaveBeenCalledOnce();
    expect(mocks.sendMessage.mock.calls[0]?.[0]).toMatchObject({ text: `two files\n\n${bothFiles}`, folderChatId: expect.any(String) });
  });

  it('a card whose second file did not go into the chat places only that one on the next send', async () => {
    const key = 'card-partial-placement';
    composerDrafts.set(key, 'two files on a card');
    const pending = deferCreation();
    const restore = failFirstPlacementOf('second.txt');
    try {
      await renderCreation(key);
      await act(async () => latestState?.enqueueAttachments([new File(['first'], 'first.txt'), new File(['second'], 'second.txt')]));
      await act(async () => latestCreation?.handleCreateSession());
      expect(mocks.createSession).not.toHaveBeenCalled();
      expect(latestState?.attachments.map(({ name }) => name)).toEqual(['first.txt', 'second.txt']);
      await act(async () => latestCreation?.handleCreateSession());
      await act(async () => pending.resolve());
      expect(placedInto()).toEqual([['first.txt', 'chat-1'], ['second.txt', 'chat-1'], ['second.txt', 'chat-1']]);
      expect(mocks.createSession).toHaveBeenCalledOnce();
      expect(cardTurnText()).toBe(`two files on a card\n\n${bothFiles}`);
    } finally {
      restore();
    }
  });

  it('a card sent to another chat after a failed try places every file into that chat', async () => {
    const key = 'card-chat-changed';
    composerDrafts.set(key, 'two files on a card');
    const pending = deferCreation();
    const restore = failFirstPlacementOf('second.txt');
    try {
      await renderCreation(key, false, 'chat-1');
      await act(async () => latestState?.enqueueAttachments([new File(['first'], 'first.txt'), new File(['second'], 'second.txt')]));
      await act(async () => latestCreation?.handleCreateSession());
      expect(mocks.createSession).not.toHaveBeenCalled();
      await renderCreation(key, false, 'chat-2');
      await act(async () => latestCreation?.handleCreateSession());
      await act(async () => pending.resolve());
      expect(placedInto()).toEqual([
        ['first.txt', 'chat-1'], ['second.txt', 'chat-1'], ['first.txt', 'chat-2'], ['second.txt', 'chat-2'],
      ]);
      expect(mocks.createSession).toHaveBeenCalledOnce();
      expect(cardTurnText()).toBe(`two files on a card\n\n${bothFiles}`);
    } finally {
      restore();
    }
  });

  it('discarding a draft whose first message did not go lets a reopened composer create a different task', async () => {
    const key = 'discard-retry';
    composerDrafts.set(key, 'old task caption');
    const pending = deferCreation();
    mocks.sendMessage.mockRejectedValueOnce(new Error('fixture-send-failed'));
    await renderCreation(key, true);
    await act(async () => latestCreation?.handleCreateSession());
    await act(async () => pending.resolve());
    expect(latestCreation?.deliveryError).not.toBeNull();
    await act(async () => composerDrafts.discard(key));
    await remountCreation(key, true);
    await act(async () => latestState?.setPrompt('a different task'));
    mocks.createSession.mockResolvedValueOnce(undefined);
    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage.mock.calls.map(([message]) => message.text)).toEqual(['old task caption', 'a different task']);
    expect(mocks.sendMessage.mock.calls[1]?.[0].sessionId).not.toBe(mocks.sendMessage.mock.calls[0]?.[0].sessionId);
    expect(latestState?.prompt).toBe('');
  });

  it('an external draft writer only changes the unsubmitted input during creation', async () => {
    const key = 'external-during-creation';
    composerDrafts.set(key, 'original caption');
    const pending = deferCreation();
    await renderCreation(key);
    await act(async () => latestCreation?.handleCreateSession());
    await act(async () => composerDrafts.set(key, 'external next draft'));
    expect(container.querySelector('textarea')?.value).toBe('external next draft');
    await act(async () => pending.resolve());
    expect(mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession.initialQueue[0].text).toBe('original caption');
    expect(latestState?.prompt).toBe('external next draft');
    expect(composerDrafts.get(key)).toBe('external next draft');
  });

  it('a completed request releases its preview once and cannot restore sent input after a callback error', async () => {
    const key = 'success-once';
    composerDrafts.set(key, 'original caption');
    const pending = deferCreation();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    mocks.created.mockImplementationOnce(() => { throw new Error('fixture-callback-failed'); });
    await renderCreation(key);
    await act(async () => latestState?.enqueueAttachments([new File(['image'], 'sent.png', { type: 'image/png' })]));
    const preview = latestState?.attachments[0]?.previewUrl;
    await act(async () => latestCreation?.handleCreateSession());
    await remountCreation(key);
    await act(async () => pending.resolve());
    expect(latestState?.prompt).toBe('');
    expect(latestState?.attachments).toEqual([]);
    expect(mocks.createSession).toHaveBeenCalledOnce();
    expect(mocks.created).toHaveBeenCalledOnce();
    expect(revoke.mock.calls.filter(([url]) => url === preview)).toHaveLength(1);
    expect(latestCreation?.deliveryError).toBeNull();
    revoke.mockRestore();
  });

  it('discarding an in-flight task releases submitted previews on later failure without restoring the new draft', async () => {
    const key = 'discard-pending';
    composerDrafts.set(key, 'in-flight caption');
    const pending = deferCreation();
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await renderCreation(key);
    await act(async () => latestState?.enqueueAttachments([new File(['image'], 'sent.png', { type: 'image/png' })]));
    const preview = latestState?.attachments[0]?.previewUrl;
    await act(async () => latestCreation?.handleCreateSession());
    await act(async () => composerDrafts.discard(key));
    await remountCreation(key);
    await act(async () => latestState?.setPrompt('a different task'));
    await act(async () => pending.reject());
    expect(latestState?.prompt).toBe('a different task');
    expect(latestState?.attachments).toEqual([]);
    expect(latestCreation?.deliveryError).toBeNull();
    expect(revoke.mock.calls.filter(([url]) => url === preview)).toHaveLength(1);
    expect(mocks.createSession).toHaveBeenCalledOnce();
    revoke.mockRestore();
  });

  it('an explicit effort reset does not inherit the remembered level again', async () => {
    remember({
      provider: 'claude', model: 'claude-opus-4-8', effort: 'high',
    });
    await renderProbe('project-1');
    expect(latestState?.effort).toBe('high');
    await act(async () => { latestState?.setEffort(null); });
    expect(latestState?.effort).toBeNull();
    await act(async () => { latestState?.setPrompt('Keep the explicit default'); });
    expect(latestState?.effort).toBeNull();
    await latestState?.rememberStartedConfiguration();
    expect(remembered()?.lastStarted).not.toHaveProperty('effort');
  });

  // gugu-dev#1579 (owner 2026-11-27 「B」) Only a level the person picked follows a model switch. The box says which one
  // it is (`pickedEffort`, handed to the model menu), keeps it in the start memory across a restart and gives it to the
  // session it starts; a level the app filled in is not one.
  it('a level picked by hand is the picked level, kept across a restart and given to the session it starts', async () => {
    // The last start ran at low, but nobody picked it.
    remember({ provider: 'claude', model: 'claude-opus-4-8', effort: 'low' });
    await renderProbe('project-1');
    expect(latestState?.effort).toBe('low');
    expect(latestState?.pickedEffort, 'a level remembered from a start is not a pick').toBeUndefined();
    await act(async () => { latestState?.setEffort('high'); });
    expect(latestState?.pickedEffort).toBe('high');
    await latestState?.rememberStartedConfiguration('session-picked-1579');
    expect(remembered()?.lastStarted).toMatchObject({ effort: 'high', pickedEffort: 'high' });
    const { pickedEffort } = await import('./last-live-effort');
    expect(pickedEffort('session-picked-1579')).toBe('high');

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderProbe('project-2');
    expect(latestState?.pickedEffort, 'after a restart the level is still the person\'s').toBe('high');
  });

  it('a level picked on the model being switched to (the model card) is a pick; one carried by the switch is not', async () => {
    await renderProbe('project-1');
    await act(async () => { latestState?.setModel('claude-sonnet-5', 'low'); });
    expect(latestState?.pickedEffort, 'carried or armed by the menu').toBeUndefined();
    await act(async () => { latestState?.setModel('claude-opus-4-8', 'high', true); });
    expect(latestState?.pickedEffort).toBe('high');
  });

  it('a level the app filled in is not remembered as picked, and a reset takes the pick back', async () => {
    remember({ provider: 'claude', model: 'claude-opus-4-8', effort: 'low' });
    await renderProbe('project-1');
    expect(latestState?.effort).toBe('low');
    await latestState?.rememberStartedConfiguration('session-filled-1579');
    expect(remembered()?.lastStarted).not.toHaveProperty('pickedEffort');
    const { pickedEffort } = await import('./last-live-effort');
    expect(pickedEffort('session-filled-1579')).toBeUndefined();

    await act(async () => { latestState?.setEffort('high'); });
    await act(async () => { latestState?.setEffort(null); });
    expect(latestState?.pickedEffort).toBeUndefined();
  });

  // #5973 —— 出厂偏好猜出来的那家不许当「上次用过的」:替身的答案顺序是
  // `initialOverride ?? rememberedProviderId ?? 'claude'`,所以「记忆有没有被传下去」看得出来。
  it('does not carry over a provider the user never chose', async () => {
    remember({
      provider: 'codex', providerChosenByUser: false, permissionMode: 'edit',
    });
    await renderProbe('project-1');

    expect(latestState?.provider).toBe('claude');
  });

  // 阳控:同一条记录,只把来路改成「用户选的」,记忆就该被传下去。
  it('carries over a provider the user did choose', async () => {
    remember({
      provider: 'codex', providerChosenByUser: true, permissionMode: 'edit',
    });
    await renderProbe('project-1');

    expect(latestState?.provider).toBe('codex');
  });

  // #5973 —— 换项目只清「这个项目里写了什么」,❌ 不清「谁来干」:从前这里连 agent 一起清,
  // 于是点了 Claude、还没发送、切一下项目就退回出厂偏好。
  it('keeps the chosen agent when the project changes', async () => {
    await renderProbe('project-1');
    mocks.setProviderOverride.mockClear();

    await renderProbe('project-2');

    expect(mocks.setProviderOverride).not.toHaveBeenCalled();
  });

  // owner 2026-09-21 真机实遇:在群页把 Codex 改成 Claude,回到「新建任务」又变回 Codex。
  // 换页面 = 重新挂载,而「这一次的选择」是挂载态;点一下就要落盘,❌ 不能等到会话建起来。
  it('a guided one-off provider does not change the usual configuration even after creation', async () => {
    remember({ provider: 'claude', model: 'usual-model' });
    const before = remembered();
    await renderProbe('project-1', { preferredProvider: 'codex', rememberConfiguration: false });
    expect(latestState?.provider).toBe('codex');
    await act(async () => { latestState?.setProvider('claude'); });
    await latestState?.rememberStartedConfiguration('guided-session');
    expect(remembered()).toEqual(before);
  });

  it('carries a manual pick across a remount of the composer', async () => {
    await renderProbe('project-1');
    await act(async () => { latestState?.setProvider('codex'); });
    expect((remembered()?.lastPicked ?? null)).toBe('codex');

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderProbe('project-2');

    expect(latestState?.provider).toBe('codex');
  });

  it('two boxes open side by side key what they show by their own agent', async () => {
    settingsStore.set('defaultAgent', 'claude');
    remember({ provider: 'claude' });
    const boxes: Record<string, InitialSessionState> = {};
    function Box({ name }: { name: string }) {
      boxes[name] = useInitialSessionState('project-1');
      return null;
    }
    const open = (...names: string[]) => act(async () => root.render(names.map((name) => React.createElement(Box, { key: name, name }))));
    await open('left', 'right');
    await act(async () => { boxes.left!.setProvider('codex'); });
    await act(async () => { boxes.right!.setProvider('claude'); });
    expect(boxes.left!.controlsFrom).not.toBe(boxes.right!.controlsFrom);
    // A box opened afterwards starts from the last pick, and finds what that box kept.
    await open('left', 'right', 'later');
    expect(boxes.later!.controlsFrom).toBe(boxes.right!.controlsFrom);
  });

  // 阴控:正在编辑一条已存记录(自动化)时,改的是那条记录的属性,❌ 不写进全局的「我上次选的」。
  it('does not record a pick made while editing a stored record', async () => {
    await act(async () => {
      root.render(React.createElement(FieldProbe, { provider: 'claude' }));
    });
    await act(async () => { latestState?.setProvider('codex'); });

    expect((remembered()?.lastPicked ?? null)).toBeNull();
  });

  it('resets the prompt by default when the project changes', async () => {
    await renderProbe('project-1');
    await setPrompt('Keep this for project one');

    expect(latestState?.prompt).toBe('Keep this for project one');

    await renderProbe('project-2');

    expect(latestState?.prompt).toBe('');
  });

  it('can preserve the prompt when the project changes', async () => {
    await renderProbe('project-1', { resetPromptOnProjectChange: false });
    await setPrompt('Keep this automation prompt');

    expect(latestState?.prompt).toBe('Keep this automation prompt');

    await renderProbe('project-2', { resetPromptOnProjectChange: false });

    expect(latestState?.prompt).toBe('Keep this automation prompt');
  });

  // 终端开关默认关:新会话走通用视角。
  it('clears project-specific issue choices and keeps the prompt and the picked permission when the project changes', async () => {
    const options = { resetPromptOnProjectChange: false };
    await renderProbe('project-1', options);

    await act(async () => {
      latestState?.setPrompt('Preserve this draft');
      latestState?.setIssueContext('Issue context for project one');
      latestState?.setIssueContextEditorOpen(true);
      latestState?.setIssueMentionContext('ENG-42', 'Details for ENG-42');
      latestState?.setPermissionMode('full-access');
    });
    expect(latestState?.permissionMode).toBe('full-access');
    expect(latestState?.issueContextEditorOpen).toBe(true);
    expect(latestState?.issueMentionContexts).toEqual({ 'ENG-42': 'Details for ENG-42' });

    await renderProbe('project-2', options);

    expect(latestState?.prompt).toBe('Preserve this draft');
    expect(latestState?.issueContext).toBeNull();
    expect(latestState?.issueContextEditorOpen).toBe(false);
    expect(latestState?.issueMentionContexts).toEqual({});
    expect(latestState?.permissionMode).toBe('full-access');
  });

  it('removes one issue mention context without removing other issues', async () => {
    await renderProbe('project-1');

    await act(async () => {
      latestState?.setIssueMentionContext('ENG-42', 'Details for ENG-42');
      latestState?.setIssueMentionContext('ENG-43', 'Details for ENG-43');
    });
    expect(latestState?.issueMentionContexts).toEqual({
      'ENG-42': 'Details for ENG-42',
      'ENG-43': 'Details for ENG-43',
    });

    await act(async () => latestState?.setIssueMentionContext('ENG-42', null));

    expect(latestState?.issueMentionContexts).toEqual({ 'ENG-43': 'Details for ENG-43' });
  });

  it('defaults to the general view when the provider supports ACP', async () => {
    await renderProbe('project-1');

    expect(latestState?.sessionView).toBe('general');
  });

  // #6264 behavior「别的机器上的编程只给用 SSH 装上的机器」:创建框的展示选项按机器分。
  describe('别的机器上的新建会话', () => {
    /** 那台机器(名下有、连着);`directTerminal` = 用 SSH 装上的。 */
    function onMachine(deviceId: string, label: string, directTerminal: boolean) {
      runInAction(() =>
        remoteHostsStore.hosts.set(deviceId, {
          device: { id: deviceId, label, isOnline: true, platform: 'linux', lastSeenAt: null, sessionDigest: null, directTerminal },
          link: 'open',
          synced: true,
        })
      );
      return machineLibraryHost({ deviceId, deviceLabel: label, online: true, lastSeenAt: null });
    }

    async function renderRemote(directTerminal: boolean) {
      await act(async () => {
        root.render(
          React.createElement(
            LibraryHostProvider,
            { value: onMachine('dev-ssh', 'ssh 机', directTerminal) },
            React.createElement(Probe, { projectId: 'project-1' })
          )
        );
      });
    }

    it('只经云端连着的机器:钉在「通用」,控件说明为什么(编程要 SSH 直连)', async () => {
      await renderRemote(false);
      expect(latestState?.sessionView).toBe('general');
      expect(latestState?.sessionViewLock).toEqual({ view: 'general', reason: 'remote-needs-ssh' });
    });

    it('任务页在别的机器上开会话:附件与本机同一条通道,只是落在那台机器上', async () => {
      await renderRemote(true);
      expect(latestState?.machine).toBe('dev-ssh');
      expect(latestState?.attachments).toEqual([]);
    });

    it('附件在发首轮之前只是 chip:发的时候才放进那个会话的文件夹(P3),交回这一轮带的文件', async () => {
      await renderRemote(true);
      mocks.placeFolderFile.mockClear();
      await act(async () => {
        await latestState?.enqueueAttachments([new File(['x'], 'notes.txt', { type: 'text/plain' })]);
      });
      expect(latestState?.attachments.map((chip) => chip.name)).toEqual(['notes.txt']);
      expect(mocks.placeFolderFile).not.toHaveBeenCalled();
      let files: unknown;
      await act(async () => {
        files = await latestState?.placeAttachments(async () => ({ chatId: 'dm-1', owner: 'owner-1' }), new Map());
      });
      expect(mocks.placeFolderFile).toHaveBeenCalledExactlyOnceWith(expect.any(Object), { chatId: 'dm-1', owner: 'owner-1' },
        { signal: expect.any(AbortSignal), onProgress: expect.any(Function) });
      expect(files).toEqual([{ itemId: 'item-notes.txt', name: 'notes.txt' }]);
    });

    it('本机新建照常走本机附件通道', async () => {
      await renderProbe('project-1');
      expect(latestState?.machine).toBeNull();
    });

    it('在这台桌面上用 SSH 装上的机器:与本机一样两种都给,默认「通用」', async () => {
      await renderRemote(true);
      expect(latestState?.sessionViewLock).toBeNull();
      expect(latestState?.sessionView).toBe('general');
      await act(async () => {
        latestState?.setSessionView('code');
      });
      expect(latestState?.sessionView).toBe('code');
    });
  });

  // 派进群里的任务(项目里的新任务)首句是 Agent 卡:终端腿要有吃得下消息首句的启动通道,
  // 与主进程起 pty 时那道闸同一个函数(providerTakesMessageStartupInPty)。
  it('locks Terminal for a dispatched task when the terminal leg cannot take the Agent card at startup', () => {
    const codexLike = {
      sessionpage: {
        'acp': { identity: 'addressable' as const, messageTransport: 'router' as const },
        'tui': { identity: 'addressable' as const, messageTransport: 'router' as const },
      },
      prompt: { kind: 'argv', startupDelivery: 'delivery-bridge' as const },
    };
    const unstartable = (prompt: typeof codexLike.prompt | { kind: string }, dispatchesToChat: boolean) =>
      terminalLegUnstartableForCreation({ sessionpage: codexLike.sessionpage, prompt, dispatchesToChat });

    expect(unstartable(codexLike.prompt, true)).toBe(true);
    expect(unstartable({ kind: 'argv' }, true)).toBe(false);
    // 不派任务(新建页)首句不是消息,codex 的终端照样可选。
    expect(unstartable(codexLike.prompt, false)).toBe(false);
  });

  it('a dispatching box shows Terminal locked to General with a reason when the agent cannot start there', async () => {
    settingsStore.set('terminal', { enabled: true });
    // 渲染一次让 fixture 落地,再改 claude 的启动通道声明。
    await renderProbe('project-1');
    const claude = (agentFixtureRef.current as Array<{ id: string; capabilities: { prompt?: unknown } }> | undefined)
      ?.find((agent) => agent.id === 'claude');
    const original = claude?.capabilities.prompt;
    try {
      claude!.capabilities.prompt = { kind: 'argv', startupDelivery: 'delivery-bridge' };
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderProbe('project-1', { dispatchesToChat: true });
      expect(latestState?.sessionViewLock).toEqual({ view: 'general', reason: 'general-required-here' });
      await act(async () => { latestState?.setSessionView('code'); });
      expect(latestState?.sessionView).toBe('general');
      expect(buildInitialSession(latestState!)?.type).toBe('acp');

      claude!.capabilities.prompt = { kind: 'argv' };
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderProbe('project-1', { dispatchesToChat: true });
      expect(latestState?.sessionViewLock).toBeNull();
      await act(async () => { latestState?.setSessionView('code'); });
      expect(buildInitialSession(latestState!)?.type).toBe('pty');
    } finally {
      claude!.capabilities.prompt = original;
    }
  });

  // owner 10-30:「允许以终端（TUI）模式启动 agent」关着,新任务一律通用、框里没有选择;
  // 开着,框里给「终端 | 通用」,默认通用,选终端建出来的是 pty。
  it('offers the Terminal / General choice only when the terminal switch is on', async () => {
    await renderProbe('project-1');
    expect(latestState?.sessionViewOffered).toBe(false);
    expect(latestState?.sessionView).toBe('general');
    expect(buildInitialSession(latestState!)?.type).toBe('acp');

    await act(async () => settingsStore.set('terminal', { enabled: true }));
    expect(latestState?.sessionViewOffered).toBe(true);
    expect(latestState?.sessionView).toBe('general');
    expect(buildInitialSession(latestState!)?.type).toBe('acp');

    await act(async () => { latestState?.setSessionView('code'); });
    expect(latestState?.sessionView).toBe('code');
    expect(buildInitialSession(latestState!)?.type).toBe('pty');
  });

  it('a stored record\'s own view (automations) overrides only this box, never a global setting', async () => {
    await renderProbe('project-1');

    await act(async () => {
      latestState?.setSessionView('code');
    });

    expect(latestState?.sessionView).toBe('code');
    expect(settingsStore.get('terminal')).toBeUndefined();
    expect(remembered()?.sessionView).toBeUndefined();

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderProbe('project-2');

    expect(latestState?.sessionView).toBe('general');
  });

  // 「已安排」的编辑器与新建页是同一个 composer:咕咕那一组照样列出来、照样预选,选择随那条自动化
  // 存下、到点交给同一个翻译点。原来它把这一组关掉,工具栏上还自己编一句「咕咕模型尚未对 X 开通」——
  // 而那时咕咕的模型明明开着。
  it('offers the Gugu group on the unattended (scheduled) surface too', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderProbe('project-1', { unattended: true }, true);
    await act(async () => latestState?.setPlatformModel('glm-5.2'));

    expect(latestState?.platformModels).toEqual([GLM]);
    expect(latestState?.platformModel).toBe('glm-5.2');
    expect(latestState?.platformNotice).toBeNull();
    expect(buildInitialSession(latestState!)?.platformModel).toEqual({ modelId: 'glm-5.2' });
  });

  // 选 harness 也是一次表态,载荷里要显式写 null —— 少了它主进程分不清「明确要 BYOK」和「没决策过」。
  it('writes an explicit null when the harness model is chosen', async () => {
    platformCatalog({ models: [GLM], agentDefault: { modelId: 'glm-5.2' } });
    await renderProbe('project-1');

    await act(async () => latestState?.setPlatformModel(null));

    expect(buildInitialSession(latestState!)).toHaveProperty('platformModel', null);
  });

  it('records a context choice only for its model in the new session', async () => {
    platformCatalog({ models: [GLM], agentDefault: { modelId: 'glm-5.2' } });
    await renderProbe('project-1');
    await act(async () => latestState?.setPlatformModel('glm-5.2'));
    expect(buildInitialSession(latestState!)).not.toHaveProperty('contextChoice');

    const contextChoice = { model: 'platform:glm-5.2', window: 200_000 };
    await act(async () => latestState?.setContextChoice?.(contextChoice));
    expect(buildInitialSession(latestState!)).toMatchObject({
      platformModel: { modelId: 'glm-5.2' },
      contextChoice,
    });
    expect(settingsStore.get('contextThresholds')).toBeUndefined();

    await act(async () => latestState?.setPlatformModel(null));
    expect(buildInitialSession(latestState!)).not.toHaveProperty('contextChoice');
  });

  it('keeps a context choice with its draft and clears it once the new task exists', async () => {
    const key = 'context-choice-creation';
    const destination = 'context-choice-destination';
    const choice = { model: 'platform:glm-5.2', window: 200_000 };
    platformCatalog({ models: [GLM], agentDefault: { modelId: 'glm-5.2' } });
    composerDrafts.set(key, 'first turn');
    const pending = deferCreation();
    await renderCreation(key);

    await act(async () => latestState?.setPlatformModel('glm-5.2'));
    await act(async () => latestState?.setContextChoice?.(choice));
    await act(async () => composerDrafts.moveToEmpty(key, destination));
    await remountCreation(destination);
    await act(async () => latestState?.setPlatformModel('glm-5.2'));
    expect(latestState?.contextChoice).toEqual(choice);

    await act(async () => latestCreation?.handleCreateSession());
    expect(mocks.createSession.mock.calls[0]?.[0].sessionConfig.initialSession.contextChoice).toEqual(choice);
    await act(async () => pending.resolve());
    expect(latestState?.contextChoice).toBeUndefined();
  });

  it('selects the provider default model instead of showing a generic model placeholder', async () => {
    await renderProbe('project-1');

    expect(latestState?.provider).toBe('claude');
    expect(latestState?.model).toBe('claude-opus-4-8');
  });

  it('persists a manual model only after that configuration starts a session', async () => {
    await renderProbe('project-1');

    await act(async () => {
      latestState?.setModel('claude-sonnet-5');
    });

    expect(latestState?.model).toBe('claude-sonnet-5');
    expect(remembered()?.lastStarted ?? null).toBeNull();

    await latestState?.rememberStartedConfiguration();
    expect(
      remembered()?.lastStarted ?? null
    ).toEqual({
      provider: 'claude',
      model: 'claude-sonnet-5',
      providerChosenByUser: true,
      permissionMode: 'edit',
    });

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderProbe('project-2');

    expect(latestState?.model).toBe('claude-sonnet-5');
  });

  it('persists and restores the permission mode with the successful launch configuration', async () => {
    await renderProbe('project-1');

    await act(async () => latestState?.setPermissionMode('full-access'));
    expect(latestState?.permissionMode).toBe('full-access');
    expect(latestState?.autoApprove).toBe(true);
    expect(remembered()?.lastStarted ?? null).toBeNull();

    await latestState?.rememberStartedConfiguration();
    expect(
      remembered()?.lastStarted ?? null
    ).toEqual({
      provider: 'claude',
      model: 'claude-opus-4-8',
      // 替身里这一格恒为 true:这几条用例测的是模型/权限档怎么落盘,不是 provider 的来路。
      providerChosenByUser: true,
      permissionMode: 'full-access',
    });

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderProbe('project-2');

    expect(latestState?.permissionMode).toBe('full-access');
  });

  it('persists and restores read-only, the mode a boolean could never represent', async () => {
    await renderProbe('project-1');

    await act(async () => latestState?.setPermissionMode('read-only'));
    await latestState?.rememberStartedConfiguration();

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderProbe('project-2');

    // ⚠️ 判据落在 permissionMode 上:autoApprove 对「只读」和「编辑」是同一个 false,
    // 只断言它的话,这条用例在档位退化回二值时照样绿。
    expect(latestState?.permissionMode).toBe('read-only');
    expect(latestState?.autoApprove).toBe(false);
  });

  // 「已安排」到点自己开,也没人守着。它的表单不摆权限控件、主进程又只收无人值守那一档 ——
  // 原来它继承会话页记住的档,上次新建选过「编辑」的人在这里只看到一句红字「此智能体不支持无人值守」,
  // 存不了、也没有控件可改。
  describe('「已安排」的权限档', () => {
    it('默认无人值守,❌ 不继承任务页记住的档', async () => {
      remember({ provider: 'claude', permissionMode: 'edit' });

      await renderProbe('project-1', { unattended: true }, true);

      expect(latestState?.permissionMode).toBe('full-access');
      expect(latestState?.autoApprove).toBe(true);
    });

    // 阴控:同一份记录、同一个出厂默认,会话页那一面必须读到记住的那一档 —— 少了它,上一条在
    // 「unattended 根本没接上、记录也没读到」时照样绿。
    it('阴控:任务页那一面仍继承记住的档', async () => {
      remember({ provider: 'claude', permissionMode: 'edit' });

      await renderProbe('project-1', undefined, true);

      expect(latestState?.permissionMode).toBe('edit');
    });
  });

  it('uses the global default for an older record without a permission field', async () => {
    remember({ provider: 'claude', model: 'claude-opus-4-8' });

    await renderProbe('project-1', undefined, true);

    expect(latestState?.permissionMode).toBe('full-access');
  });

  // 摆一个不生效的档位,比少一个档危险得多:用户以为锁住了 agent,实际照跑不误。
  it('drops a remembered read-only when the agent has no such mode', async () => {
    remember({ provider: 'droid', permissionMode: 'read-only' });

    await renderProbe('project-1');

    expect(latestState?.provider).toBe('droid');
    expect(latestState?.permissionMode).toBe('edit');
  });

  it('does not restore Full access when the remembered provider lacks the capability', async () => {
    remember({ provider: 'cursor', permissionMode: 'full-access' });

    // 设置关着(默认 = edit):这样「错误地照 remembered 恢复 full-access」才读得出区别 ——
    // ladder-less 家的默认跟设置走之后,开着设置时默认本来就是 full-access,判据会失去分辨力。
    await renderProbe('project-1', undefined, false);

    expect(latestState?.provider).toBe('cursor');
    expect(latestState?.autoApprove).toBe(false);
    expect(latestState?.permissionMode).toBe('edit');
  });

  // ladder-less 家(autoApprove 阶梯没有、但 acp 腿有自治物化 —— kimi fixture 与 pi 同形)
  // 的会话页默认跟「默认自动批准」那颗设置走。#5608 曾把这一支硬编码 'edit',pi 于是默认
  // approval-required,每个工具弹一次 yes 卡,而设置开关对它完全失效(owner 2026-09-19 报障)。
  describe('ladder-less 家的任务页默认跟出厂设置走', () => {
    // 用 last-started 记录预选 provider(cursor/droid 用例同一条已被验证的路);
    // ❌ 不能走 state.setProvider —— 那个是转发给宿主的 override 回调,换不了草稿的 provider。
    // 记录里带 permissionMode:'edit' —— 它对 ladder-less 家必须被忽略,恰好多断言一层:
    // remembered 的 edit ❌ 不得压过设置开关给的那一档。
    const pickKimi = async (autoApproveByDefault: boolean) => {
      remember({ provider: 'kimi', permissionMode: 'edit' });
      await renderProbe('project-1', undefined, autoApproveByDefault);
    };

    it('设置开 ⇒ full-access(pi 不再逐工具询问)', async () => {
      await pickKimi(true);

      expect(latestState?.provider).toBe('kimi');
      expect(latestState?.permissionMode).toBe('full-access');
      // 阶梯不存在 ⇒ 旧布尔通道仍为 false:权限只由 permissionMode 表达。
      expect(latestState?.autoApprove).toBe(false);
    });

    it('阴控:设置关 ⇒ edit,开关对 ladder-less 家恢复含义', async () => {
      await pickKimi(false);

      expect(latestState?.permissionMode).toBe('edit');
    });
  });

  it('fails loud when the successful configuration cannot be persisted', async () => {
    await renderProbe('project-1');
    const persistenceError = new Error('storage unavailable');
    settingsStore.failure = persistenceError;
    try {
      await expect(latestState?.rememberStartedConfiguration()).rejects.toBe(persistenceError);
    } finally {
      settingsStore.failure = null;
    }
  });
});

describe('InitialSessionField', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    queryClient.clear();
    followRendererSession('SIGNED_IN', 'fixture-owner');
    latestState = undefined;
    // ⚠️ 这一句原来**没有**,于是本 describe 的每个用例都继承上一个用例留下的目录状态 ——
    // 一直没出事,只因为在此之前没人在这里改过它,值恒是上一个 describe 的 beforeEach 留下的
    // READY_CATALOG。2026-08-26 加一条 `unavailable` 的用例,后面四条当场变红,
    // 而红的地方与那条用例毫无关系(「selectedModel 是 undefined」),看起来像别的 bug。
    // ⇒ 用例之间的独立性不能靠「没人碰过」。
    harnessCatalog(READY_CATALOG);
    guguOfferRef.current = { offered: true };
    harnessCredentialRef.current = 'unknown';
    harnessCredentialRef.lastArgs = null;
    harnessCredentialRef.refresh = undefined;
    // 同上:空态是用例自己拨上去的,不还原就会漏给后面每一条。
    effectiveProviderRef.noProviderSelected = false;
    mocks.editorText = '';
    mocks.lastChatComposerProps = null;
    // 默认:主进程没有这个 handler(M 侧尚未接线,或用户没登录)——目录取不到,分组缺席。
    mocks.invoke.mockRejectedValue(new Error('No handler registered'));

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost',
    });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('localStorage', dom.window.localStorage);
    dom.window.localStorage.clear();
    settingsStore.reset();

    container = dom.window.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    dom.window.close();
    // 用例里挂上的「别的机器」只属于那一条:@ 弹层读这张表,留着就会多出一行「没读到」。
    runInAction(() => remoteHostsStore.hosts.clear());
  });

  async function renderField(props: React.ComponentProps<typeof FieldProbe> = {}) {
    await act(async () => {
      // 「去登录」打开的连接面板读连接列表(react-query)。
      root.render(React.createElement(QueryClientProvider, { client: queryClient }, React.createElement(FieldProbe, props)));
    });
    // The shared catalog query notifies on the next macrotask.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  /**
   * The Gugu catalog's answer is the second one after an empty first (auth race retry), so an
   * empty or failing fixture answers after the retry delay. The harness notice waits for it: the
   * catalog decides whether the session goes through the harness login at all.
   */
  async function guguCatalogAnswers() {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)); });
  }

  it('lets task creation consume the draft after success instead of clearing on Enter', async () => {
    await renderField();
    expect((mocks.lastChatComposerProps as ChatComposerProps).editorOptions?.clearOnSubmit).toBe(false);
  });

  /**
   * 清单口径:**acp 或 pty 任有一条可用即可**（owner 2026-08-28）。
   *
   * ⚠️ 这条 2026-08-28 之前钉的是相反的口径 —— 「按开关选出的那**一个** surface 过滤」，
   * 于是开关关着时只有协议腿的引擎整个从选择器里消失（owner 实测:kimi 看不到，且残留的选择
   * 还渲染出一句红字 `Agent "kimi" has no usable session-page integration for this session mode`）。
   * 那条用例把这个 bug 焊死了:它是绿的，而产品是坏的。
   *
   * ⇒ 现在两种开关状态下清单**相同**；开关的真实含义退回到「两条腿都能跑时优先用哪条」。
   * 反例对照:`qoder` 那个 fixture 的 `sessionpage` 是空的（两条腿都不可用），它在两种状态下都
   * **不该**出现 —— 没有它，「两边一样」可能只是因为过滤根本没在起作用。
   */
  /**
   * 只有聊天腿的引擎（opencode）：终端那一段灰掉是对的 —— 它没有终端腿。但选中的必须是
   * **聊天**，因为这条会话真的跑在聊天里。
   *
   * ⚠️ 这条钉的是一个真出过的形状：那一支曾经写死 `checked={false}`，于是用户看到的是
   * 「Chat UI 是关的，而且我还拨不动」——owner 2026-08-28 实测原话：
   * 「这里写死了,没法切换为 chatui,没法测」。控件的状态必须等于会话的真实形态。
   *
   * 反例对照在同一条里：claude / kimi 两条腿都有 ⇒ 两段都**选得动**。没有它，「灰掉」这一半
   * 可能只是因为控件对谁都不可用。
   */
  it('searches the live session_peers roster and keeps the canonical user target', async () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    mocks.invoke.mockImplementation((channel: string) => {
      if (channel === 'sessionpage:session-peers') {
        return Promise.resolve([
          {
            sessionId: 'codex-conversation',
            engine: 'codex',
            title: 'Codex 1',
            identity: { users: { id: userId, display_name: 'Codex 1', gugu_number: null } },
          },
        ]);
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });
    Object.defineProperty(dom.window, 'electronAPI', {
      configurable: true,
      value: { invoke: mocks.invoke },
    });

    await renderField();
    const items = await chatComposerProps().mentionProvider!.search('codex');
    expect(items).toEqual([
      expect.objectContaining({
        id: `aid:${userId}`,
        label: `aid:${userId}`,
        name: 'Codex 1',
        role: 'agent',
      }),
    ]);
  });

  it('opens the product page of an agent Gugu cannot install here', async () => {
    await renderField();
    const props = chatComposerProps();
    act(() => {
      props.onAgentAction?.('claude');
    });
    expect(mocks.navigate).toHaveBeenCalledWith('apps', {
      location: { tab: 'agents', installed: undefined, detail: undefined },
      agentDetail: { kind: 'agent-app-detail', agentId: 'claude' },
    });
  });

  it('preserves the selected linked issue pill', async () => {
    const linkedIssue: LinkedIssue = {
      provider: 'linear',
      identifier: 'ENG-123',
      displayIdentifier: 'ENG-123',
      title: 'Fix flaky tests',
      url: 'https://linear.app/acme/issue/ENG-123/fix-flaky-tests',
    };

    await renderField({ linkedIssue, includeIssueContextByDefault: true });

    expect(mocks.editorApi.prependMention).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'issue:linear:ENG-123',
        label: 'issue:linear:ENG-123',
        name: 'ENG-123',
        kind: 'issue',
        description: 'Fix flaky tests',
      })
    );
  });

  it('keeps the linked issue out of the @ popup so only one owner inserts that pill', async () => {
    const linkedIssue: LinkedIssue = {
      provider: 'linear',
      identifier: 'ENG-123',
      displayIdentifier: 'ENG-123',
      title: 'Fix flaky tests',
      url: 'https://linear.app/acme/issue/ENG-123/fix-flaky-tests',
    };
    const userId = '22222222-2222-4222-8222-222222222222';
    mocks.invoke.mockImplementation((channel: string) => {
      if (channel === 'sessionpage:session-peers') {
        return Promise.resolve([
          {
            sessionId: 'codex-conversation',
            engine: 'codex',
            title: 'ENG-123 helper',
            identity: { users: { id: userId, display_name: 'ENG-123 helper', gugu_number: null } },
          },
        ]);
      }
      return Promise.reject(new Error(`unexpected channel ${channel}`));
    });
    Object.defineProperty(dom.window, 'electronAPI', {
      configurable: true,
      value: { invoke: mocks.invoke },
    });

    await renderField({ linkedIssue, includeIssueContextByDefault: true });

    // The query matches the issue by identifier AND title, so an issue item would show up here if
    // the popup still offered one. Only the local session comes back — the issue pill stays owned
    // by the prepend/remove effect, which is the only thing that knows whether the context is on.
    const items = await chatComposerProps().mentionProvider!.search('ENG-123');
    expect(items.map((item) => item.label)).toEqual([`aid:${userId}`]);
    expect(items.some((item) => item.kind === 'issue')).toBe(false);
  });

  async function selectModel(optionId: string) {
    const onModelChange = chatComposerProps().onModelChange;
    await act(async () => onModelChange?.(optionId));
  }

  // #4956 —— product spec「模型来源与 UI」的默认预选规则:自家默认这条路
  // 判得出无凭据时,新会话默认预选落到平台目录第一条(服务端 sort_order 的第一位)。
  describe('uncredentialed harness default (#4956)', () => {
    const SELECTED_READY = { ...READY_CATALOG, selected: 'claude-opus-4-8' };

    it('preselects the first platform model when the harness default has no credential', async () => {
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [GLM, QWEN_NO_MULTIPLIER], agentDefault: null });

      await renderField();

      // 凭据读数问的必须是活目录自报的 selected —— 换一个 id 判出来的凭据不归属这条默认。
      expect(harnessCredentialRef.lastArgs).toEqual({
        providerId: 'claude',
        modelId: 'claude-opus-4-8',
      });
      expect(latestState?.platformModel).toBe('glm-5.2');
      expect(latestState?.model).toBeNull();
      expect(chatComposerProps().selectedModel).toBe('platform:glm-5.2');
    });

    it('keeps the harness default while the credential reading is unknown', async () => {
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'unknown';
      platformCatalog({ models: [GLM], agentDefault: null });

      await renderField();

      expect(latestState?.platformModel).toBeNull();
      expect(chatComposerProps().selectedModel).toBe('claude-opus-4-8');
    });

    it('preselects the first platform model when the harness itself demands login', async () => {
      harnessCatalog({ kind: 'auth-required', authMethods: [], efforts: [], selectedEffort: null });
      platformCatalog({ models: [GLM], agentDefault: null });

      await renderField();

      expect(latestState?.platformModel).toBe('glm-5.2');
      expect(latestState?.model).toBeNull();
    });

    it('judges the remembered harness model, not the catalog default, and still rescues it', async () => {
      // 记录写在**会话创建成功**那一刻,证明不了模型调用真跑通(#4956 的死法正发生在创建之后
      // 的第一次调用)⇒ 恢复的模型同样要过凭据判读,❌ 不豁免。
      remember({ provider: 'claude', model: 'claude-sonnet-5' });
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [GLM], agentDefault: null });

      await renderField();

      // 判读对象必须是将要预选的那个(恢复的 sonnet),❌ 不是目录自报的 selected(opus):
      // 只判 selected 会把一条明明有凭据的恢复路误改到平台,或反过来放走一条死路。
      expect(harnessCredentialRef.lastArgs).toEqual({
        providerId: 'claude',
        modelId: 'claude-sonnet-5',
      });
      expect(latestState?.platformModel).toBe('glm-5.2');
      expect(latestState?.model).toBeNull();
    });

    it('restores a remembered harness model whose credential reading is unknown', async () => {
      remember({ provider: 'claude', model: 'claude-sonnet-5' });
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'unknown';
      platformCatalog({ models: [GLM], agentDefault: null });

      await renderField();

      expect(latestState?.platformModel).toBeNull();
      expect(chatComposerProps().selectedModel).toBe('claude-sonnet-5');
    });

    it('lets an explicit harness model choice beat the credential fallback', async () => {
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [GLM], agentDefault: null });

      await renderField();
      expect(latestState?.platformModel).toBe('glm-5.2');
      await selectModel('claude-sonnet-5');

      // 选自家模型就是「这条会话不上平台」的表态 —— 兜底不再回来顶掉它。
      expect(latestState?.platformModel).toBeNull();
      expect(chatComposerProps().selectedModel).toBe('claude-sonnet-5');
    });

    it('falls back to nothing when the platform catalog is empty', async () => {
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [], agentDefault: null });

      await renderField();

      // 平台目录空(没登录咕咕/引擎不入目录)时没有可落的点 —— 维持现状,❌ 不编一个 id。
      expect(latestState?.platformModel).toBeNull();
    });

    it('still rescues an uncredentialed default when the remembered platform model got delisted', async () => {
      // 记住的平台模型下架 ≠ 回到自家死路:那一档判不中要**继续往下走**到凭据兜底,
      // ❌ 不在「记录在但目录里没有」处定格成 null。
      remember({ provider: 'claude', platformModel: 'retired-model' });
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [GLM], agentDefault: null });

      await renderField();

      expect(latestState?.platformModel).toBe('glm-5.2');
      expect(latestState?.model).toBeNull();
    });

    // #7056 product spec:免费档的默认预选落在**他能用的**模型里排第一的那条,
    // ❌ 新用户第一句话就撞上「要会员」。目录把会员模型照列在前面也一样。
    it('skips members-only models when it falls back to the platform catalog', async () => {
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [OPUS_MEMBERS_ONLY, GLM], agentDefault: null });

      await renderField();

      expect(latestState?.platformModel).toBe('glm-5.2');
      expect(chatComposerProps().selectedModel).toBe('platform:glm-5.2');
    });

    it('does not reopen on a remembered model that now needs a membership', async () => {
      // 会员到期降回免费档:上次用的会员模型还记着,但它已经选不了 —— 往下走到凭据兜底。
      remember({ provider: 'claude', platformModel: 'claude-opus-5-5' });
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [OPUS_MEMBERS_ONLY, GLM], agentDefault: null });

      await renderField();

      expect(latestState?.platformModel).toBe('glm-5.2');
    });

    it('leaves members-only and hidden models out of the picker entirely', async () => {
      harnessCatalog(SELECTED_READY);
      platformCatalog({ models: [GLM, OPUS_MEMBERS_ONLY, GLM_HIDDEN], agentDefault: null });

      await renderField();

      // 下拉里只放点得中、跑得起来的(owner 2026-10-10:列着用不了的「像是埋雷」)——
      // 要会员的去设置「模型」页升级解锁,关掉的在那一页再打开。
      const ids = Object.keys(chatComposerProps().modelOptions ?? {});
      expect(ids).toContain('platform:glm-5.2');
      expect(ids).not.toContain('platform:claude-opus-5-5');
      expect(ids).not.toContain('platform:glm-5.3');
    });

    it('does not preselect a model he hid in settings', async () => {
      harnessCatalog(SELECTED_READY);
      harnessCredentialRef.current = 'uncredentialed';
      platformCatalog({ models: [GLM_HIDDEN, GLM], agentDefault: { modelId: 'glm-5.3' } });

      await renderField();

      expect(latestState?.platformModel).toBe('glm-5.2');
    });
  });

  it('carries a picked platform model into the create-task payload', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await selectModel('platform:glm-5.2');

    expect(latestState?.platformModel).toBe('glm-5.2');
    const payload = buildInitialSession(latestState!);
    expect(payload?.platformModel).toEqual({ modelId: 'glm-5.2' });
    // 模型由网关签发的 token 钉死,harness 侧不再报一个与它打架的值。
    expect(payload?.model).toBeUndefined();
    expect(payload?.effort).toBeUndefined();
  });

  it('leaves platformModel off the payload when a harness model is picked', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await selectModel('platform:glm-5.2');
    expect(latestState?.platformModel).toBe('glm-5.2');

    await selectModel('claude-sonnet-5');

    expect(latestState?.platformModel).toBeNull();
    expect(chatComposerProps().selectedModel).toBe('claude-sonnet-5');
    const payload = buildInitialSession(latestState!);
    expect(payload?.model).toBe('claude-sonnet-5');
    // 显式 null,不是缺席 —— 缺席留给「这条路径根本没有 composer」那一态。
    expect(payload).toHaveProperty('platformModel', null);
  });

  // Chat UI(ACP)与终端(pty)都能用「咕咕提供的模型」,所以这个开关只决定会话类型 ——
  // 它既不撤走咕咕模型，也不动已经选好的模型。
  it('keeps platform models first when switching to the general view', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await selectModel('platform:glm-5.2');
    expect(latestState?.platformModel).toBe('glm-5.2');

    await act(async () => latestState?.setSessionView('general'));

    expect(latestState?.platformModel).toBe('glm-5.2');
    // 选了平台模型就没有 harness 模型可言,acp 会话上同样如此。
    expect(latestState?.model).toBeNull();
    expect(chatComposerProps().selectedModel).toBe('platform:glm-5.2');
    expect(Object.keys(chatComposerProps().modelOptions ?? {})).toEqual([
      'platform:glm-5.2',
      'claude-opus-4-8',
      'claude-sonnet-5',
    ]);
    // 没有冲突可说了:这行字只留给目录本身取不到的情况。
    expect(latestState?.platformNotice).toBeNull();
    // acp 载荷照常带上三态字段 —— 被静默丢掉就等于「界面写着咕咕的模型、实际花用户自己的 Key」。
    const payload = buildInitialSession(latestState!);
    expect(payload?.type).toBe('acp');
    expect(payload?.platformModel).toEqual({ modelId: 'glm-5.2' });
  });

  // 上一条是「切过去的过程中」,这条是「一进来就停在通用视角」(终端开关关着):
  // 预选、分组、载荷都得与编程视角一致,而不是靠切一次才回来。
  it('offers the platform group when the composer opens in the general view', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });
    settingsStore.set('terminal', { enabled: false });

    await renderField();
    await selectModel('platform:glm-5.2');

    expect(latestState?.sessionView).toBe('general');
    expect(latestState?.platformModel).toBe('glm-5.2');
    expect(chatComposerProps().selectedModel).toBe('platform:glm-5.2');
    expect(Object.keys(chatComposerProps().modelOptions ?? {})).toContain('platform:glm-5.2');
    const payload = buildInitialSession(latestState!);
    expect(payload?.type).toBe('acp');
    expect(payload?.platformModel).toEqual({ modelId: 'glm-5.2' });
  });

  it('leaves the platform pick untouched when switching back to the code view', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await selectModel('platform:glm-5.2');
    await act(async () => latestState?.setSessionView('general'));
    await act(async () => latestState?.setSessionView('code'));

    expect(latestState?.platformModel).toBe('glm-5.2');
    expect(latestState?.platformNotice).toBeNull();
    expect(chatComposerProps().selectedModel).toBe('platform:glm-5.2');
    const payload = buildInitialSession(latestState!);
    expect(payload?.type).toBe('pty');
    expect(payload?.platformModel).toEqual({ modelId: 'glm-5.2' });
  });

  // The account catalog could not be read: the group is absent and the composer says so by reason code with a retry
  // (it may clear by itself); ❌ the raw network or server text (#6264 d22 / #6478 mac1). Harness models stay selectable.
  it('says a catalog that could not be read by reason code with a retry, never by the raw reason', async () => {
    platformCatalog({ models: [], agentDefault: null, catalogError: 'net::ERR_PROXY_CONNECTION_FAILED' });

    await renderField();
    await guguCatalogAnswers();

    expect(latestState?.platformNotice).toBe('guguCatalog.reason.host-not-ready');
    expect(toolbarText()).not.toContain('net::');
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'guguCatalog.reason.host-not-ready', action: expect.objectContaining({ label: 'harnessCatalog.retry' }) }));
    expect(latestState?.retryPlatformCatalog).toBeTypeOf('function');
    expect(chatComposerProps().selectedModel).toBe('claude-opus-4-8');
  });

  it('offers the Gugu group when the machine says it is offered, and withdraws it when the machine stops offering it', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await guguCatalogAnswers();
    expect(latestState?.platformModels).toEqual([GLM]);
    expect(latestState?.platformNotice).toBeNull();

    guguOfferRef.current = { offered: false, reason: 'gugu-models:no-identity-chat' };
    // The machine's answer is read again (as on every mount and focus): the group follows it.
    await act(async () => { await queryClient.refetchQueries(); });
    await guguCatalogAnswers();
    expect(latestState?.platformModels).toEqual([]);
    expect(latestState?.platformNotice).toBe('guguCatalog.reason.no-identity-chat');
  });

  // #137 owner 2026-10-23:「已经说了设备下线,这里有必要再说一个错误的提示吗」—— 目录是问那台机器要的,
  // 机器没连上时问不到是机器的事,由右下角机器的提示说;这一格 ❌ 再报「模型列表尚未就绪」+「重试」。
  it('says nothing about the platform catalog while the chosen machine is not connected', async () => {
    // 机器停了之后要过一会儿这边才知道:那段时间里问的那一次已经落成了「尚未就绪」。
    platformCatalog({ models: [], agentDefault: null, catalogError: 'gugu-models:host-not-ready' });
    const renderOn = async (online: boolean) => {
      await act(async () => {
        root.render(
          React.createElement(
            LibraryHostProvider,
            { value: machineLibraryHost({ deviceId: 'dev-off', deviceLabel: 'Mac 1', online, lastSeenAt: null }) },
            React.createElement(FieldProbe, {})
          )
        );
      });
      await act(async () => {});
    };
    await renderOn(true);
    await guguCatalogAnswers();
    expect(latestState?.platformNotice).toBe('guguCatalog.reason.host-not-ready');
    // 这边知道它没连上了:那句是机器离线的结果,不再说
    await renderOn(false);

    expect(latestState?.platformNotice).toBeNull();
    expect(latestState?.retryPlatformCatalog).toBeUndefined();
    expect(toolbarText()).not.toContain('guguCatalog.reason');
    expect(toolbarText()).not.toContain('harnessCatalog.retry');
  });

  it('defaults to the model the harness itself has selected', async () => {
    // 真机(mac1)抓到的第二个缺口,比第一个严重:下拉换成了活目录,默认值却还在读插件静态表。
    // 于是界面显示「Not selected」,而载荷里带的是 `claude-opus-4-8` —— 正是 claude 2.1.229
    // 不认、会把窗口回落成 200K 的那个 id,也就是 owner 最初报的那个 bug。
    harnessCatalog({
      kind: 'ready',
      models: [
        { id: 'default', name: 'Default (recommended)' },
        { id: 'opus[1m]', name: 'Opus (1M context)' },
      ],
      selected: 'opus[1m]',
      efforts: [],
      selectedEffort: null,
    });

    await renderField();

    expect(latestState?.model).toBe('opus[1m]');
    expect(buildInitialSession(latestState!)?.model).toBe('opus[1m]');
  });

  it('picks no model at all when the catalog never arrived', async () => {
    // 没有清单就是没有模型。❌ 不许从静态表捡一个用户看不见、也改不掉的 id 塞进载荷 ——
    // 交给 harness 用它自己的默认,那才是诚实的空。
    harnessCatalog({ kind: 'not-installed' });

    await renderField();

    expect(latestState?.model).toBeNull();
  });

  it('the agents or the model list read before, a re-read that failed: said with a retry, both still offered', async () => {
    harnessCatalog({ kind: 'ready', models: [{ id: 'opus', name: 'Opus' }], selected: 'opus', efforts: [], selectedEffort: null });
    platformCatalog({ models: [GLM], agentDefault: null });
    try {
      keptReadErrors.agents = new Error('machine unreachable');
      await renderField();
      expect(noticeText()).toMatch(/Could not load the latest content|无法获取最新内容/);
      expect(chatComposerProps().agentOptions?.length).toBeGreaterThan(0);
      keptReadErrors.agents = null;
      await renderField();
      expect(mocks.dismissNotice).toHaveBeenCalled();
      mocks.notify.mockClear();
      keptReadErrors.catalog = new Error('harness gone');
      await renderField();
      expect(noticeText()).toMatch(/Could not load the latest content|无法获取最新内容/);
      expect(Object.keys(chatComposerProps().modelOptions ?? {})).toContain('opus');
    } finally {
      keptReadErrors.agents = null;
      keptReadErrors.catalog = null;
    }
  });

  it('stays silent about the model catalog while no agent is selected', async () => {
    // #5740 —— 「还没选 agent」是合法空态。那时根本没有目录要读,`harnessCatalogState` 恒停在
    // `unknown`,这一格若照常渲染就是一句永不结束的「正在读取可用模型…」。
    // 从前它被 providerError 顺带挡住(那时「没选」算一条错误),空态化之后必须自己挡。
    effectiveProviderRef.noProviderSelected = true;

    await renderField();

    expect(latestState?.harnessNotice).toBeNull();
    expect(toolbarText()).not.toContain('harnessCatalog.loading');
  });

  it('does not judge the harness login before the Gugu catalog says which route the session takes', async () => {
    // Each New task mount starts from an empty Gugu catalog. Judging the harness then raised
    // "Claude Code requires sign-in" and retracted it once the Gugu model arrived (owner 11-10).
    harnessCatalog({
      kind: 'auth-required',
      authMethods: [{ id: 'oauth', name: 'OAuth', kind: 'agent' }],
      efforts: [],
      selectedEffort: null,
    });
    let answer: (response: PlatformModelCatalogResponse) => void = () => {};
    mocks.invoke.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));

    await renderField();
    expect(mocks.notify).not.toHaveBeenCalled();

    await act(async () => answer({ models: [GLM], agentDefault: null }));
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it.each([true, false])('keeps the install warning only when the remote auto-install explanation is absent (%s)', async (showNote) => {
    harnessCatalog({ kind: 'not-installed' });
    await renderField();
    const agents = agentFixtureRef.current;
    mocks.notify.mockClear();
    agentFixtureRef.current = (agents as Array<{ id: string }>).map(agent =>
      agent.id === 'claude' ? { ...agent, reading: 'not-detected' } : agent);
    try {
      await act(async () => root.render(React.createElement(QueryClientProvider, { client: queryClient },
        React.createElement(LibraryHostProvider, {
          value: machineLibraryHost({ deviceId: 'remote', deviceLabel: 'Remote', online: true, lastSeenAt: null }),
          children: React.createElement(FieldProbe, { options: {
            remoteInstall: { machine: { deviceId: 'remote', label: 'Remote' }, showNote },
          } }),
        }),
      )));
      expect(latestState?.remoteInstall.beforeCreate).toBeTypeOf('function');
      expect(latestState?.machine).toBe('remote');
      expect(latestState?.remoteInstall.note).not.toBeNull();
      await guguCatalogAnswers();
      const titles = noticeText();
      expect(titles.includes('harnessCatalog.notInstalled')).toBe(!showNote);
    } finally {
      agentFixtureRef.current = agents;
    }
  });

  it('tells apart not-installed from needs-login', async () => {
    // ⚠️ 下面这些 authMethods fixture 只喂给 notice / 弹窗那一层，而那一层只读 `id` / `name`。
    // `kind` 取的是 schema 的**缺省值** `agent`（「无 `type` 即 agent」），
    // ❌ **不是**对该厂商真实方言的断言 —— 真实方言（qoder / kimi 实测都是 `terminal`）
    // 由 `tests/unit/desktop/electron/harnessModelCatalogAcp.test.ts` 钉。
    // 三种失败要给三句不同的话:该装的去装,该登录的去登录 —— 混成一句等于没说。
    harnessCatalog({
      kind: 'auth-required',
      authMethods: [{ id: 'oauth', name: 'OAuth', kind: 'agent' }],
      efforts: [],
      selectedEffort: null,
    });

    await renderField();
    await guguCatalogAnswers();

    expect(latestState?.harnessNotice).toBe('harnessCatalog.authRequiredWith|Claude Code|OAuth');
    expect(noticeText()).toContain('harnessCatalog.authRequiredWith');
  });

  /** 「去登录」打开的是这一家的连接面板(#2507,与订阅页、资源库详情同一块),留在原草稿 —— ❌ 跳资源库、❌ 自己弹登录终端。 */
  function expectConnectionPanel(provider: string, machine: string | null) {
    const panel = latestState?.connectionPanel;
    expect(React.isValidElement(panel)).toBe(true);
    expect((panel as React.ReactElement).type).toBe(SubscriptionConnections);
    expect((panel as React.ReactElement<{ agent: { id: string }; machine: string | null }>).props)
      .toMatchObject({ agent: { id: provider }, machine });
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(modalStore.activeModalId).not.toBe('agentSignInModal');
  }

  it.each([
    { provider: 'claude', expired: false },
    { provider: 'codex', expired: false },
    { provider: 'kimi', expired: false },
    { provider: 'kimi', expired: true },
  ])('omits the model menu login entry for $provider (expired: $expired)', async ({ provider, expired }) => {
    harnessCatalog({
      kind: 'auth-required',
      authMethods: [{ id: 'login', name: 'Vendor sign-in', kind: 'agent' }],
      efforts: [],
      selectedEffort: null,
      expired,
    });
    await renderField({ provider });
    expect(chatComposerProps()).not.toHaveProperty('modelUnlock');
    expect(chatComposerProps()).not.toHaveProperty('onModelUnlock');
    expect(modalStore.activeModalId).not.toBe('agentSignInModal');
  });

  it('tells a forced-login harness how to sign in, and does not claim Gugu models work', async () => {
    // qoder 那一家:没有厂商账号**什么都跑不起来**,咕咕的模型也一样。
    // ⇒ 弹窗给指引(「怎么登」+ 一条真通向终端的出口);❌ 不许同时冒出那句
    //   「咕咕自己的模型现在就能用」—— 那对这一家是假话。
    harnessCatalog({
      kind: 'auth-required',
      authMethods: [{ id: 'qoder-terminal', name: 'Login with Qoder', kind: 'agent' }],
      efforts: [],
      selectedEffort: null,
    });
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField({ provider: 'qoder' });

    // ⚠️ 原来这里断言的是「那条 byok toast 没弹给 qoder」。那条 toast 2026-08-28 整个删了,
    //    照抄会变成一句**恒真**的空话。换成它真正守着的那件事:`byokLoginOptional` 对这一家
    //    必须仍为 false —— 它一旦被误判成 true,`harnessNoticeMessage` 就会被闭掉,
    //    工具栏上那句「需要先登录」会连同它一起消失。这一条能红。
    expect(noticeText(), 'A required login must remain visible through the shared outlet').toContain(
      'harnessCatalog.authRequiredWith'
    );

    expect(modalStore.activeModalId).toBe('harnessLoginRequiredModal');
    const args = modalStore.activeModalArgs as {
      harnessName: string;
      authMethods: string[];
      signInMethod: { id: string; description?: string } | null;
      onSuccess: (result: { action: string }) => void;
    };
    expect(args.harnessName).toBe('Qoder CLI');
    // 「怎么登」必须说得出来 —— 光有一个方法名(authMethods)只是换了个说法重复「需要登录」。
    expect(args.signInMethod?.id).toBe('qoder-login');
    expect(args.signInMethod?.description).toContain('qodercli login');

    mocks.navigate.mockClear();
    await act(async () => { args.onSuccess({ action: 'sign-in' }); });

    // #2507:「去登录」打开这一家的连接面板(「添加连接 → 账号」),❌ 跳资源库、❌ 这里再弹一个登录终端。
    expectConnectionPanel('qoder', null);
  });

  it('offers no sign-in exit when the harness declares no CLI login', async () => {
    // 阴性对照。少了它,上面两条与「这个字段恒有值」同形 —— 一个永远为真的判据。
    // 控件要么真生效要么不渲染:开不了登录终端时,弹窗只剩「知道了」。
    harnessCatalog({
      kind: 'auth-required',
      authMethods: [{ id: 'oauth', name: 'OAuth', kind: 'agent' }],
      efforts: [],
      selectedEffort: null,
    });

    await renderField({ provider: 'nologin' });

    expect(modalStore.activeModalId).toBe('harnessLoginRequiredModal');
    expect(
      (modalStore.activeModalArgs as { signInMethod: unknown }).signInMethod
    ).toBeNull();
  });

  it('shows the unavailable model catalog notice without a login button in the toolbar', async () => {
    harnessCatalog({
      kind: 'auth-required',
      authMethods: [{ id: 'login', name: 'Login with Kimi account', kind: 'agent' }],
      efforts: [],
      selectedEffort: null,
    });
    await renderField({ provider: 'kimi' });
    await guguCatalogAnswers();
    expect(noticeText()).toContain('harnessCatalog.authRequiredWith');
    expect(toolbarOpensSignIn()).toBe(false);
  });

  it('drops the sign-in notice when one of the person\'s API-key models runs on this harness', async () => {
    // 阴性对照是上一条:同一家、同一个 auth-required,没有 API key 模型时那句「需要先登录」在。
    // 有一条这家能跑的 API key 模型时,不登录也有路(Antigravity 没登 Google 照样跑完一轮),❌ 再说「需要先登录」。
    harnessCatalog({
      kind: 'auth-required',
      authMethods: [{ id: 'login', name: 'Login with Kimi account', kind: 'agent' }],
      efforts: [],
      selectedEffort: null,
    });
    mocks.customModels = [{
      id: 'own-key', name: 'Own key', credentialRef: 'own-key-ref', keySaved: true, preset: null,
      endpoints: [{ protocol: 'openai-chat-completions', baseUrl: 'http://127.0.0.1:9/v1' }],
      models: [{ id: 'own-model', label: 'Own model' }],
    }];
    modalStore.closeModal(); // 单例:上一条用例开的窗会留到这里。
    await renderField({ provider: 'kimi' });
    await guguCatalogAnswers();
    expect(noticeText()).not.toContain('harnessCatalog.authRequiredWith');
    expect(modalStore.activeModalId).not.toBe('harnessLoginRequiredModal');
  });

  it('drops the harness notice once a platform model is picked', async () => {
    // 平台模型的会话根本不经过本机 harness,这时再说「尚未安装 Claude Code」是句噪音。
    harnessCatalog({ kind: 'not-installed' });
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await selectModel('platform:glm-5.2');

    expect(latestState?.platformModel).toBe('glm-5.2');
    expect(latestState?.harnessNotice).toBeNull();
    expect(toolbarText()).not.toContain('harnessCatalog.');
  });

  it('keeps an outdated engine said and blocks the start, a Gugu model or not (owner 12-06: Kilo 7.5.6)', async () => {
    // A Gugu model still runs on this computer's harness: one below its floor fails to start either way.
    harnessCatalog({
      kind: 'unavailable', reason: 'kilocode acp requires harness runtime 7.8.27 or newer; found 7.5.6.',
      reasonCode: 'runtime-outdated', upgrade: { installedVersion: '7.5.6', supportedFloor: '7.8.27' },
    });
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await selectModel('platform:glm-5.2');

    expect(latestState?.platformModel).toBe('glm-5.2');
    expect(latestState?.harnessNotice).toBe('harnessCatalog.runtimeOutdated|Claude Code|7.5.6|7.8.27');
    expect(latestState?.engineOutdated).toBe(true);
  });

  it('holds the model trigger while the Gugu catalog is on its way (❌ the harness default, then a Gugu model)', async () => {
    mocks.invoke.mockImplementation(() => new Promise(() => {}));
    await renderField();

    expect(latestState?.modelKnown).toBe(false);
    expect(latestState?.platformNotice).toBeNull();
    expect(chatComposerProps().modelUnknown).toBe(true);
  });

  it('remembers a started platform model so the next composer opens on it', async () => {
    platformCatalog({ models: [GLM], agentDefault: null });

    await renderField();
    await selectModel('platform:glm-5.2');
    await latestState?.rememberStartedConfiguration();

    expect(
      remembered()?.lastStarted ?? null
    ).toEqual({
      provider: 'claude',
      platformModel: 'glm-5.2',
      // 权限档跟着**出厂默认**走,不是这条用例的被测对象(它测的是「记住的平台模型能不能
      // 原样带回下一次 composer」)。
      providerChosenByUser: true,
      permissionMode: 'full-access',
    });

    await act(async () => root.unmount());
    root = createRoot(container);
    await renderField();

    expect(latestState?.platformModel).toBe('glm-5.2');
  });

  // What the field itself hands the composer (a stand-in here: these read its props and call its callbacks) for the
  // controls the cases above leave alone.
  describe('composer controls', () => {
    /** The agent list before a case added to it, put back after the case. */
    let agentsBefore: unknown[] | undefined;

    afterEach(() => {
      if (agentsBefore) agentFixtureRef.current = agentsBefore;
      agentsBefore = undefined;
      agentFixtureRef.installing.clear();
      mocks.promptLibrary = [];
      mocks.appPrompts = [];
      mocks.droppedPath = '';
      mocks.lastViewerProps = null;
    });

    /** Adds agents to the list for this case (the default list exists once something has read it), then clears the box. */
    async function addAgents(...extra: object[]) {
      await renderField();
      agentsBefore = agentFixtureRef.current;
      agentFixtureRef.current = [...(agentsBefore ?? []), ...extra];
      await act(async () => root.render(null));
    }

    /** An installed agent with a chat (ACP) leg only; `capabilities` replaces any of its fields. */
    function acpAgent(id: string, name: string, capabilities: object) {
      return {
        id,
        name,
        status: 'available',
        reading: 'installed',
        capabilities: {
          acp: { kind: 'supported' },
          autoApprove: { kind: 'none' },
          models: { kind: 'none' },
          effort: { kind: 'none' },
          sessionpage: { acp: { identity: 'addressable', messageTransport: 'router' } },
          ...capabilities,
        },
      };
    }

    it.each(['auto', 'method', 'path'])('lets only automatic Codex reach preflight below the chat floor (%s)', async (kind) => {
      await addAgents({ ...acpAgent('codex', 'Codex', {}), used: { kind } });
      harnessCatalog({ kind: 'unavailable', reason: 'old Codex', reasonCode: 'runtime-outdated',
        upgrade: { installedVersion: '0.120.0', supportedFloor: '0.136.0' } });
      await renderField({ provider: 'codex' });
      expect(latestState?.provider).toBe('codex');
      expect(latestState?.engineOutdated).toBe(kind !== 'auto');
    });

    it.each(['auto', 'path'])('selects broken Codex for preflight only in automatic mode (%s)', async (kind) => {
      await addAgents({ ...acpAgent('codex', 'Codex', {}), used: { kind }, status: 'error', reading: 'detected-but-broken' });
      await renderField();
      const codex = chatComposerProps().agentOptions?.find(option => option.id === 'codex');
      expect(codex).toBeDefined();
      expect(Boolean(codex?.action)).toBe(kind !== 'auto');
    });

    async function flush() {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    }

    /** The Terminal / General control the field puts in the composer's toolbar, as it hands it over (null = none). */
    function sessionViewControlProps(): React.ComponentProps<typeof SessionViewControl> | null {
      const extra = chatComposerProps().toolbarExtra;
      if (!React.isValidElement<{ children?: React.ReactNode }>(extra)) return null;
      const control = React.Children.toArray(extra.props.children)
        .find((child) => React.isValidElement(child) && child.type === SessionViewControl);
      return control ? (control as React.ReactElement<React.ComponentProps<typeof SessionViewControl>>).props : null;
    }

    it('frames the composer: the placeholder names the agent, the verb tag is drawn for it, the inline send forwards', async () => {
      await renderField();
      expect(chatComposerProps().placeholder).toBe('Describe what the agent should do, or use / to select a prompt...');
      expect(chatComposerProps().showSubmitButton).toBe(false);
      expect(chatComposerProps().canSubmit).toBe(false);
      // No send of its own: submitting does nothing.
      expect(() => chatComposerProps().onSubmit('typed text')).not.toThrow();

      const tag = vi.fn((agentId: string | undefined) => `tag:${agentId}`);
      const onSubmit = vi.fn();
      await renderField({ fieldProps: {
        placeholder: (name: string) => `What should ${name} do?`,
        verb: { tone: 'task', tag },
        onSubmit,
        canSubmit: true,
        textareaClassName: 'fixture-textarea',
      } });
      const props = chatComposerProps();
      expect(props.placeholder).toBe('What should Claude Code do?');
      expect(props.tone).toBe('task');
      expect(tag).toHaveBeenLastCalledWith('claude');
      expect(props.leading).toBe('tag:claude');
      expect(props.className).toBe('fixture-textarea');
      expect(props.showSubmitButton).toBe(true);
      expect(props.canSubmit).toBe(true);
      void props.onSubmit('typed text');
      expect(onSubmit).toHaveBeenCalledOnce();
      expect(onSubmit).toHaveBeenCalledWith();

      // No agent chosen yet: the tag is drawn for none.
      effectiveProviderRef.noProviderSelected = true;
      await renderField({ fieldProps: { verb: { tone: 'task', tag } } });
      expect(tag).toHaveBeenLastCalledWith(undefined);
      expect(chatComposerProps().selectedAgent).toBeUndefined();
    });

    it('lists the agents that have a session-page leg, offers to install a missing one, and a pick is the provider override', async () => {
      await addAgents({
        id: 'aider',
        name: 'Aider',
        status: 'missing',
        reading: 'not-detected',
        capabilities: {
          acp: { kind: 'none' },
          autoApprove: { kind: 'none' },
          models: { kind: 'none' },
          effort: { kind: 'none' },
          sessionpage: { tui: { identity: 'addressable', messageTransport: 'local-session' } },
        },
      });
      agentFixtureRef.installing.add('aider');
      await renderField();

      const options = chatComposerProps().agentOptions ?? [];
      // Qoder and No Login CLI have no usable leg: not offered. The missing one sorts after the installed ones.
      expect(options.map(({ id, groupLabel, disabled }) => [id, groupLabel, disabled])).toEqual([
        ['claude', 'agentsPage.installed', false],
        ['cursor', 'agentsPage.installed', false],
        ['kimi', 'agentsPage.installed', false],
        ['droid', 'agentsPage.installed', false],
        ['opencode', 'agentsPage.installed', false],
        ['aider', 'agentsPage.notInstalled', false],
      ]);
      expect(options.filter((option) => option.action).map(({ id, action }) => [id, action])).toEqual([
        ['aider', { label: 'composer.agentInstall', busy: true, busyLabel: 'composer.agentInstalling' }],
      ]);
      expect(chatComposerProps().agentOptionsLoading).toBe(false);
      expect(chatComposerProps().selectedAgent).toBe('claude');

      await act(async () => chatComposerProps().onAgentChange?.('kimi'));
      expect(mocks.setProviderOverride).toHaveBeenLastCalledWith('kimi');
      expect(remembered()?.lastPicked).toBe('kimi');
    });

    it('starts the install from the menu and keeps the agent as the pick', async () => {
      await addAgents({ id: 'aider', name: 'Aider', status: 'missing', reading: 'not-detected',
        installOptions: [{ method: 'mise', managed: true }],
        capabilities: { acp: { kind: 'none' }, autoApprove: { kind: 'none' }, models: { kind: 'none' }, effort: { kind: 'none' },
          sessionpage: { tui: { identity: 'addressable', messageTransport: 'local-session' } } } });
      await renderField();
      await act(async () => chatComposerProps().onAgentAction?.('aider'));
      expect(installAgents).toHaveBeenCalledWith(['aider']);
      expect(remembered()?.lastPicked).toBe('aider');
      expect(mocks.navigate).not.toHaveBeenCalled();
    });

    it('offers the permission levels by their Gugu names, selects the draft level, and takes back only Gugu levels', async () => {
      await renderField();
      const options = chatComposerProps().permissionModeOptions ?? {};
      // Claude's own ids (default / acceptEdits / bypassPermissions) are keyed by the level each stands for.
      expect(Object.keys(options)).toEqual(['read-only', 'edit', 'full-access', 'own']);
      expect(options['read-only']).toMatchObject({
        name: 'sessionSettings.permissionReadOnly',
        description: 'sessionSettings.permissionReadOnlyHint|Claude Code',
      });
      expect(chatComposerProps().selectedPermissionMode).toBe('full-access');

      await act(async () => chatComposerProps().onPermissionModeChange?.('read-only'));
      expect(latestState?.permissionMode).toBe('read-only');
      expect(chatComposerProps().selectedPermissionMode).toBe('read-only');
      // A provider's own id is not a level of the draft.
      await act(async () => chatComposerProps().onPermissionModeChange?.('bypassPermissions'));
      expect(latestState?.permissionMode).toBe('read-only');

      // The toggle off (the scheduled surface), or an agent without auto-approve: no menu, nothing selected.
      await renderField({ fieldProps: { showAutoApproveToggle: false } });
      expect(chatComposerProps().permissionModeOptions).toBeNull();
      expect(chatComposerProps().selectedPermissionMode).toBeUndefined();
      await renderField({ provider: 'cursor' });
      expect(chatComposerProps().permissionModeOptions).toBeNull();
      expect(chatComposerProps().selectedPermissionMode).toBeUndefined();
    });

    it('Grok always runs with full access: the toolbar says so and a pick does not change it', async () => {
      await addAgents(acpAgent('grok', 'Grok', { autoApprove: { kind: 'supported' } }));
      await renderField({ provider: 'grok' });

      expect(toolbarText()).toContain('sessionSettings.grokPermissionWarning');
      expect(latestState?.permissionMode).toBe('full-access');
      expect(chatComposerProps().selectedPermissionMode).toBe('full-access');
      await act(async () => chatComposerProps().onPermissionModeChange?.('read-only'));
      expect(latestState?.permissionMode).toBe('full-access');
      expect(latestState?.autoApprove).toBe(true);
    });

    it('an exhaustive level table moves a level it lacks to the nearest declared one that is not looser', async () => {
      await addAgents(acpAgent('strict', 'Strict CLI', {
        autoApprove: { kind: 'supported', modesExhaustive: true, modes: { 'read-only': { id: 'ask' }, 'full-access': { id: 'yolo' } } },
      }));
      // Remembered at Edit, which this agent lacks: the next stricter level it declares.
      remember({ provider: 'strict', permissionMode: 'edit' });
      await renderField({ provider: 'strict' });

      expect(latestState?.permissionMode).toBe('read-only');
      expect(latestState?.autoApprove).toBe(false);
      expect(Object.keys(chatComposerProps().permissionModeOptions ?? {})).toEqual(['read-only', 'full-access', 'own']);
      expect(chatComposerProps().selectedPermissionMode).toBe('read-only');

      await act(async () => chatComposerProps().onPermissionModeChange?.('full-access'));
      expect(latestState?.permissionMode).toBe('full-access');
      expect(latestState?.autoApprove).toBe(true);
      // Nothing declared at or below Plan: the strictest level it declares.
      await act(async () => chatComposerProps().onPermissionModeChange?.('plan'));
      expect(latestState?.permissionMode).toBe('read-only');
    });

    it('puts the Terminal / General control in the toolbar only when offered, showing the view the agent will run', async () => {
      // Says it speaks ACP but declares no general leg: only the terminal runs.
      await addAgents(acpAgent('halfwired', 'Half Wired', {
        sessionpage: { tui: { identity: 'addressable', messageTransport: 'router' } },
      }));
      await renderField();
      expect(chatComposerProps().toolbarExtra).toBeUndefined();

      await act(async () => settingsStore.set('terminal', { enabled: true }));
      await renderField();
      expect(sessionViewControlProps()).toMatchObject({ value: 'general', lock: null, agentName: 'Claude Code', disabled: false });
      await act(async () => sessionViewControlProps()?.onChange('code'));
      expect(latestState?.sessionView).toBe('code');
      expect(sessionViewControlProps()?.value).toBe('code');

      // A chat leg only: General and locked there, whatever the box prefers.
      await renderField({ provider: 'opencode' });
      expect(sessionViewControlProps()).toMatchObject({
        value: 'general', lock: { view: 'general', reason: 'general-only' }, agentName: 'OpenCode',
      });
      // A general leg it cannot reach: Terminal and locked there.
      await renderField({ provider: 'halfwired' });
      expect(sessionViewControlProps()).toMatchObject({
        value: 'code', lock: { view: 'code', reason: 'code-only' }, agentName: 'Half Wired',
      });
    });

    it('typing writes the prompt and the agents it mentions; removing the issue pill detaches the issue', async () => {
      const linkedIssue: LinkedIssue = {
        provider: 'linear',
        identifier: 'ENG-123',
        displayIdentifier: 'ENG-123',
        title: 'Fix flaky tests',
        url: 'https://linear.app/acme/issue/ENG-123/fix-flaky-tests',
      };
      const userId = '33333333-3333-4333-8333-333333333333';
      mocks.invoke.mockImplementation((channel: string) => channel === 'sessionpage:session-peers'
        ? Promise.resolve([{
          sessionId: 'codex-conversation',
          engine: 'codex',
          title: 'Codex 1',
          identity: { users: { id: userId, display_name: 'Codex 1', gugu_number: null } },
        }])
        : Promise.reject(new Error(`unexpected channel ${channel}`)));
      Object.defineProperty(dom.window, 'electronAPI', { configurable: true, value: { invoke: mocks.invoke } });

      await renderField({ linkedIssue, includeIssueContextByDefault: true });
      expect(latestState?.issueContext).not.toBeNull();
      // The @ popup has shown this agent, so its pill can be resolved from the text.
      await chatComposerProps().mentionProvider!.search('codex');
      mocks.editorApi.removeMention.mockClear();
      mocks.editorApi.setText.mockClear();

      const withIssue = `@[ENG-123](issue:linear:ENG-123) @[Codex 1](aid:${userId}) look again`;
      mocks.editorText = withIssue;
      await act(async () => chatComposerProps().onInputChange?.(withIssue));
      expect(latestState?.prompt).toBe(withIssue);
      expect(latestState?.mentionContext).toBe(`"@Codex 1" = aid:${userId} (agent)`);
      expect(latestState?.issueContext).not.toBeNull();
      expect(mocks.editorApi.removeMention).not.toHaveBeenCalled();

      const withoutIssue = `@[Codex 1](aid:${userId}) look again`;
      mocks.editorText = withoutIssue;
      await act(async () => chatComposerProps().onInputChange?.(withoutIssue));
      expect(latestState?.issueContext).toBeNull();
      expect(mocks.editorApi.removeMention).toHaveBeenCalledWith('issue:linear:ENG-123');
      // Typing is not written back into the editor; a prompt set from outside it (a draft, a reset) is.
      expect(mocks.editorApi.setText).not.toHaveBeenCalled();
      await act(async () => latestState?.setPrompt('from the draft'));
      expect(mocks.editorApi.setText).toHaveBeenCalledWith('from the draft');
    });

    it('draws an issue pill with its provider icon and nothing for other pills; mentions off means no @ popup', async () => {
      await renderField();
      const renderIcon = chatComposerProps().renderMentionIcon!;
      const icon = renderIcon({ id: 'issue:linear:ENG-123', label: 'issue:linear:ENG-123', kind: 'issue' });
      expect(React.isValidElement<{ provider?: string }>(icon) ? icon.props.provider : null).toBe('linear');
      expect(renderIcon({ id: 'issue:', label: 'issue:', kind: 'issue' })).toBeNull();
      expect(renderIcon({ id: '/tmp/notes.txt', label: '/tmp/notes.txt', kind: 'file' })).toBeNull();
      expect(chatComposerProps().mentionProvider).toBeDefined();

      // Automation prompts are plain text.
      await renderField({ enableMentions: false });
      expect(chatComposerProps().mentionProvider).toBeUndefined();
    });

    it('the / menu groups commands, native skills, and saved prompts without changing the values sent to the editor', async () => {
      harnessCatalog({
        ...READY_CATALOG,
        commands: [
          { name: '$review-project', description: 'Review using a skill' },
          { name: 'review', description: 'Review the diff', input: { hint: '<path>' } },
          { name: 'init', description: 'Write AGENTS.md' },
        ],
      });
      mocks.promptLibrary = [
        { id: 'p1', title: 'Review checklist', prompt: 'Check the tests\nthen the docs' },
        { id: 'p2', title: 'Release notes', prompt: 'Draft the notes' },
      ];
      mocks.appPrompts = [
        { key: 'fixture/review', appName: 'Fixture app', title: 'Review app instructions', prompt: 'Check the App report', otherTitles: [] },
      ];
      await renderField();

      expect(await chatComposerProps().queryCommands!(' REV ')).toEqual({
        items: [
          { id: 'review', name: 'review', token: '/review', description: 'Review the diff', behavior: 'insert', inputHint: '<path>', section: 'chat.commands' },
          { id: '$review-project', name: '$review-project', token: '$review-project', description: 'Review using a skill', behavior: 'insert', section: 'chat.skills' },
          { id: 'prompts:manage', name: 'Manage my prompts', label: 'Manage my prompts', behavior: 'execute', section: 'chat.promptCommandsGroup', sectionAction: true },
          {
            id: 'prompt:p1', name: 'Review checklist', label: 'Review checklist', description: 'Check the tests', behavior: 'insert',
            kind: 'prompt', token: 'Check the tests\nthen the docs', section: 'chat.promptCommandsGroup',
          },
          {
            id: 'app-prompt:fixture/review', name: 'Review app instructions', label: 'Review app instructions', description: 'Check the App report',
            behavior: 'insert', kind: 'prompt', token: 'Check the App report', section: 'chat.promptCommandsGroup',
          },
        ],
      });
      expect(mocks.createSession).not.toHaveBeenCalled();
    });

    it('the / menu keeps the prompt plus for an App-only match', async () => {
      harnessCatalog({ ...READY_CATALOG, commands: [] });
      mocks.appPrompts = [{ key: 'fixture/one', appName: 'Fixture app', title: 'Only App', prompt: 'Use this exact text', otherTitles: [] }];
      await renderField();
      expect(await chatComposerProps().queryCommands!('only app')).toMatchObject({
        items: [
          { id: 'prompts:manage', behavior: 'execute', sectionAction: true, section: 'chat.promptCommandsGroup' },
          { id: 'app-prompt:fixture/one', kind: 'prompt', token: 'Use this exact text', section: 'chat.promptCommandsGroup' },
        ],
      });
    });

    it.each([
      { name: 'reported empty', catalog: { ...READY_CATALOG, commands: [] }, emptyLabel: 'chat.noMatchingCommands' },
      { name: 'not reported', catalog: READY_CATALOG, emptyLabel: undefined },
      { name: 'pending', catalog: { kind: 'unknown' } as const, emptyLabel: undefined },
    ])('the / menu says no matches only for an authoritative catalog: $name', async ({ catalog, emptyLabel }) => {
      harnessCatalog(catalog);
      await renderField();
      expect(await chatComposerProps().queryCommands!('no-match-here')).toEqual({ items: [], emptyLabel });
      expect(mocks.createSession).not.toHaveBeenCalled();
    });

    it('the thinking control writes the level picked, and an empty pick resets it', async () => {
      await renderField();
      expect(Object.keys(chatComposerProps().effortOptions ?? {})).toEqual(['low', 'high']);

      await act(async () => chatComposerProps().onEffortChange?.('low'));
      expect(latestState?.effort).toBe('low');
      expect(latestState?.pickedEffort).toBe('low');
      expect(chatComposerProps().selectedEffort).toBe('low');
      expect(chatComposerProps().pickedEffort).toBe('low');

      await act(async () => chatComposerProps().onEffortChange?.(''));
      expect(latestState?.effort).toBeNull();
      expect(latestState?.pickedEffort).toBeUndefined();
      expect(chatComposerProps().selectedEffort).toBeUndefined();
    });

    it('files dropped or picked become chips, images only where the model takes them, and a file chip opens its preview', async () => {
      await renderField();
      const picker = container.querySelector('input[type="file"]') as HTMLInputElement;
      const click = vi.spyOn(picker, 'click').mockImplementation(() => {});
      chatComposerProps().onAttach?.();
      expect(click).toHaveBeenCalledOnce();

      await act(async () => chatComposerProps().onFilesDropped?.([new File(['a'], 'notes.txt', { type: 'text/plain' })]));
      await flush();
      expect(latestState?.attachments.map((chip) => chip.name)).toEqual(['notes.txt']);
      expect(chatComposerProps().attachments?.map((chip) => chip.name)).toEqual(['notes.txt']);

      // The picker hands over its files and is emptied, so picking the same file again fires again.
      let pickerValue = 'C:\\fakepath\\plan.md';
      Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['b'], 'plan.md', { type: 'text/markdown' })] });
      Object.defineProperty(picker, 'value', { configurable: true, get: () => pickerValue, set: (next: string) => { pickerValue = next; } });
      await act(async () => { picker.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
      await flush();
      expect(latestState?.attachments.map((chip) => chip.name)).toEqual(['notes.txt', 'plan.md']);
      expect(pickerValue).toBe('');

      // A model that takes no images: the images are refused out loud, the rest still queue.
      await renderField({ stateOverrides: { acceptsImageAttachments: false } });
      await act(async () => chatComposerProps().onImageFilesDropped?.([
        new File(['i'], 'shot.png', { type: 'image/png' }),
        new File(['c'], 'log.txt', { type: 'text/plain' }),
      ]));
      await flush();
      expect(mocks.toast).toHaveBeenCalledWith({ title: 'customModels.imagesUnsupported', variant: 'destructive' });
      expect(latestState?.attachments.map((chip) => chip.name)).toEqual(['notes.txt', 'plan.md', 'log.txt']);

      // A file chip opens in the preview dialog (an image would open in the image viewer instead).
      const notes = latestState!.attachments[0]!;
      act(() => chatComposerProps().onViewAttachment?.(notes, document.createElement('div')));
      expect(mocks.lastViewerProps).toMatchObject({ open: true, name: 'notes.txt' });
      act(() => (mocks.lastViewerProps as { onOpenChange: (open: boolean) => void }).onOpenChange(false));
      expect(mocks.lastViewerProps).toMatchObject({ open: false });

      // The chip's × hands back the chips kept.
      await act(async () => chatComposerProps().onAttachmentsChange?.(latestState!.attachments.filter((chip) => chip.name !== 'plan.md')));
      expect(latestState?.attachments.map((chip) => chip.name)).toEqual(['notes.txt', 'log.txt']);

      // Attachments off (the scheduled surface): no way to add, drop or remove files.
      await renderField({ fieldProps: { enableAttachments: false } });
      const props = chatComposerProps();
      expect([props.onAttach, props.onImageFilesDropped, props.onFilesDropped, props.onDirectoriesDropped, props.onAttachmentsChange])
        .toEqual([undefined, undefined, undefined, undefined, undefined]);
    });

    it('keeps a dropped file out of the chips if the attachment queue rejects it', async () => {
      const enqueueAttachments = vi.fn<InitialSessionState['enqueueAttachments']>();
      enqueueAttachments.mockRejectedValueOnce(new Error('queue unavailable'));
      await renderField({ stateOverrides: { enqueueAttachments } });
      const note = new File(['notes'], 'notes.txt', { type: 'text/plain' });

      await act(async () => chatComposerProps().onFilesDropped?.([note]));
      await flush();

      expect(enqueueAttachments).toHaveBeenCalledExactlyOnceWith([note]);
      expect(chatComposerProps().attachments).toEqual([]);
    });

    it('reports an image-only drop without enqueueing when the selected model cannot read images', async () => {
      const enqueueAttachments = vi.fn<InitialSessionState['enqueueAttachments']>();
      await renderField({ stateOverrides: { acceptsImageAttachments: false, enqueueAttachments } });
      mocks.toast.mockClear();

      await act(async () => chatComposerProps().onImageFilesDropped?.([
        new File(['image'], 'shot.png', { type: 'image/png' }),
      ]));

      expect(enqueueAttachments).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({
        title: 'customModels.imagesUnsupported',
        variant: 'destructive',
      });
      expect(chatComposerProps().attachments).toEqual([]);
    });

    it('a folder dropped becomes a path pill on this computer; a machine reached without SSH refuses it out loud', async () => {
      await renderField();
      mocks.droppedPath = '/Users/me/notes';
      act(() => chatComposerProps().onDirectoriesDropped?.([new File([], 'notes')], []));
      expect(mocks.editorApi.insertMention).toHaveBeenCalledWith({ id: '/Users/me/notes', label: '/Users/me/notes', kind: 'file', name: 'notes' });

      // No path for it (pasted, not dropped from the file manager): nothing is inserted.
      mocks.editorApi.insertMention.mockClear();
      mocks.droppedPath = '';
      act(() => chatComposerProps().onDirectoriesDropped?.([new File([], 'pasted')], []));
      expect(mocks.editorApi.insertMention).not.toHaveBeenCalled();

      await renderField({ stateOverrides: { machine: 'dev-cloud' } });
      mocks.droppedPath = '/Users/me/notes';
      act(() => chatComposerProps().onDirectoriesDropped?.([new File([], 'notes')], []));
      expect(mocks.toast).toHaveBeenCalledWith({
        title: 'chat.folderDropUnsupportedTitle', description: 'chat.folderDropUnsupportedDescription', variant: 'destructive',
      });
      expect(mocks.editorApi.insertMention).not.toHaveBeenCalled();
    });
  });
});


describe('first-use model defaults (#7582)', () => {
  const ds = { ...GLM, id: 'deepseek-v4.1-flash' };
  const luna = { ...GLM, id: 'gpt-6-luna' };
  const catalog = { models: [GLM, ds, luna], agentDefault: null, sessionSelection: undefined, catalogError: null };

  it('selects each engine’s own default even when it is not first in the catalog', () => {
    expect(resolvePlatformModel(catalog, 'claude', undefined, null, false)).toBe(ds.id);
    expect(resolvePlatformModel(catalog, 'codex', undefined, null, false)).toBe(luna.id);
  });

  it('keeps explicit choices and prior platform or credentialed own-model choices', () => {
    expect(resolvePlatformModel(catalog, 'claude', null, null, false)).toBeNull();
    expect(resolvePlatformModel(catalog, 'claude', GLM.id, null, false)).toBe(GLM.id);
    expect(resolvePlatformModel(catalog, 'claude', undefined, { provider: 'claude', platformModel: GLM.id, providerChosenByUser: true }, false)).toBe(GLM.id);
    expect(resolvePlatformModel(catalog, 'claude', undefined, { provider: 'claude', model: 'sonnet', providerChosenByUser: true }, false)).toBeNull();
    expect(resolvePlatformModel({ ...catalog, agentDefault: { modelId: GLM.id } }, 'claude', undefined, null, false)).toBe(GLM.id);
  });

  it('never preselects hidden or restricted factory models', () => {
    for (const blocked of [{ ...ds, hidden: true }, { ...ds, requiresMembership: true }]) {
      const restricted = { ...catalog, models: [blocked, GLM] };
      expect(resolvePlatformModel(restricted, 'claude', undefined, null, false)).toBeNull();
      expect(resolvePlatformModel(restricted, 'claude', undefined, null, true)).toBe(GLM.id);
    }
  });

  it('uses the free default when Claude’s preferred model is unavailable', () => {
    expect(resolvePlatformModel({ ...catalog, models: [luna] }, 'claude', undefined, null, false)).toBe(luna.id);
  });
});

describe('the permission picked in the box is the one the agent starts with', () => {
  let root: Root;
  beforeEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
    followRendererSession('SIGNED_IN', 'fixture-owner');
    mocks.invoke.mockRejectedValue(new Error('No handler registered'));
    mocks.createSession.mockReset().mockResolvedValue(undefined);
    harnessCatalog(READY_CATALOG);
    settingsStore.reset();
    settingsStore.set('sessions', { autoGenerateName: false, autoApproveByDefault: true, includeIssueContextByDefault: false });
    // The engines' own declarations, not the fixtures above: what a tier becomes for each is read from them.
    agentFixtureRef.current = (['codex', 'claude', 'pi', 'hermes', 'mimocode'] as const).map((id) => ({
      id, name: id, installOptions: [], status: 'available', reading: 'installed', capabilities: pluginRegistry.get(id)!.capabilities,
    }));
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('localStorage', dom.window.localStorage);
    root = createRoot(dom.window.document.getElementById('root')!);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    agentFixtureRef.current = undefined;
    composerDrafts.discard('box');
    vi.unstubAllGlobals();
  });

  type Engine = 'codex' | 'claude';
  const ASK = { codex: ':read-only', claude: 'default' };
  const render = (props: Partial<React.ComponentProps<typeof NewSessionComposer>> & { computer?: string; engine?: Engine }) => {
    const { computer = 'local', engine = 'codex', ...rest } = props;
    return act(async () => root.render(React.createElement(QueryClientProvider, { client: queryClient },
      React.createElement(NewSessionComposer, { key: computer, draftKey: 'box', projectId: undefined, workspaceId: rest.projectId ? `${rest.projectId}-root` : null, preferredProvider: engine, ...rest }))));
  };
  const pickAsk = async () => {
    expect(chatComposerProps().selectedPermissionMode).toBe('full-access');
    await act(async () => chatComposerProps().onPermissionModeChange?.('read-only'));
    expect(chatComposerProps().selectedPermissionMode).toBe('read-only');
  };
  const send = () => act(async () => chatComposerProps().onSubmit('touch a file'));
  /** The engine's own name of the tier the session was created with. */
  const startedAs = (engine: Engine | 'pi' | 'hermes' | 'mimocode') => {
    expect(mocks.createSession).toHaveBeenCalledOnce();
    const { permissionMode } = (mocks.createSession.mock.calls[0]![0] as { sessionConfig: { initialSession: { permissionMode: GuguPermissionMode } } }).sessionConfig.initialSession;
    const { autoApprove } = pluginRegistry.get(engine)!.capabilities;
    return autoApprove.kind === 'supported' ? autoApprove.modes?.[permissionMode]?.id : undefined;
  };

  it.each([
    ['codex', {}], ['claude', {}],
    ['codex', { birthChatId: 'chat-1', agentCardChatId: 'chat-1' }], ['claude', { birthChatId: 'chat-1', agentCardChatId: 'chat-1' }],
  ] as const)('%s, sent before a folder is chosen %j', async (engine, group) => {
    let choose!: (chosen: boolean) => void;
    const askFolder = () => new Promise<boolean>((resolve) => { choose = resolve; });
    composerDrafts.set('box', 'touch a file');
    await render({ engine, ...group, askFolder });
    await pickAsk();
    await send();
    expect(mocks.createSession).not.toHaveBeenCalled();
    await render({ engine, ...group, projectId: 'project-1' });
    await act(async () => choose(true));
    expect(startedAs(engine)).toBe(ASK[engine]);
  });

  it.each(['codex', 'claude'] as const)('%s, another folder', async (engine) => {
    composerDrafts.set('box', 'touch a file');
    await render({ engine, projectId: 'project-1' });
    await pickAsk();
    await render({ engine, projectId: 'project-2' });
    expect(chatComposerProps().selectedPermissionMode).toBe('read-only');
    await send();
    expect(startedAs(engine)).toBe(ASK[engine]);
  });

  it('leaving the page and coming back', async () => {
    composerDrafts.set('box', 'touch a file');
    await render({ projectId: 'project-1' });
    await pickAsk();
    await act(async () => root.render(null));
    await render({ projectId: 'project-1' });
    expect(chatComposerProps().selectedPermissionMode).toBe('read-only');
    await send();
    expect(startedAs('codex')).toBe(ASK.codex);
  });

  it('a folder on another computer, which opens the box anew', async () => {
    composerDrafts.set('box', 'touch a file');
    await render({ projectId: 'project-1' });
    await pickAsk();
    await render({ projectId: 'project-2', computer: 'other-computer' });
    expect(chatComposerProps().selectedPermissionMode).toBe('read-only');
    await send();
    expect(startedAs('codex')).toBe(ASK.codex);
  });

  it.each(['codex', 'claude'] as const)('%s, picked for the next one while the last is still being created', async (engine) => {
    let created!: () => void;
    mocks.createSession.mockImplementationOnce(() => new Promise<void>((resolve) => { created = resolve; }));
    composerDrafts.set('box', 'the first');
    await render({ engine, projectId: 'project-1' });
    await send();
    await act(async () => composerDrafts.forKey('box').setPrompt('the second'));
    await pickAsk();
    await act(async () => created());
    expect(chatComposerProps().selectedPermissionMode).toBe('read-only');
    mocks.createSession.mockClear();
    await send();
    expect(startedAs(engine)).toBe(ASK[engine]);
  });

  it('picked for the first and left alone: the next one opens with it, and shows nothing else on the way', async () => {
    let created!: () => void;
    mocks.createSession.mockImplementationOnce(() => new Promise<void>((resolve) => { created = resolve; }));
    remember({ provider: 'codex', permissionMode: 'full-access' });
    composerDrafts.set('box', 'the first');
    await render({ projectId: 'project-1' });
    await pickAsk();
    await send();
    await act(async () => composerDrafts.forKey('box').setPrompt('the second'));
    const shown = new Set<unknown>();
    let props = mocks.lastChatComposerProps;
    Object.defineProperty(mocks, 'lastChatComposerProps', { configurable: true, get: () => props, set: (next: ChatComposerProps) => { props = next; shown.add(next.selectedPermissionMode); } });
    try { await act(async () => created()); }
    finally { Object.defineProperty(mocks, 'lastChatComposerProps', { configurable: true, writable: true, value: props }); }
    expect(composerDrafts.forKey('box').permissionMode).toBeNull();
    expect([...shown]).toEqual(['read-only']);
  });

  describe('a first message that did not go: the next send makes another agent, with what is picked now', () => {
    const file = { chip: { id: 'f', name: 'a.txt', kind: 'file', mimeType: 'text/plain' }, file: new File(['x'], 'a.txt') };
    const empty = { ok: true, value: { turns: [], hasOlder: false } };
    const nav = appState.navigation as unknown as { viewParamsStore: Record<string, unknown>; currentViewId?: string; navigate?: unknown; forgetViewParams?: unknown };
    const madeAs = () => mocks.createSession.mock.calls.map(([made]) => (made as { sessionConfig: { initialSession: { id: string; permissionMode: string } } }).sessionConfig.initialSession);
    /** The box after its first message did not go; the person is on the new agent's page unless `elsewhere`. */
    const failOnce = async ({ elsewhere = false, meanwhile = '' } = {}) => {
      mocks.sessionSnapshot.mockReset().mockResolvedValue(empty);
      mocks.createSession.mockImplementation(async (made: { sessionConfig: { initialSession: { id: string } } }, options?: { onOptimistic?: () => void }) => {
        options?.onOptimistic?.();
        nav.viewParamsStore.session = { sessionId: made.sessionConfig.initialSession.id };
        nav.currentViewId = elsewhere ? 'screen' : 'session';
        if (meanwhile) composerDrafts.forKey('box').setPrompt(meanwhile);
      });
      nav.navigate = mocks.navigate;
      nav.forgetViewParams = () => { delete nav.viewParamsStore.session; };
      mocks.sendMessage.mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
      const draft = composerDrafts.forKey('box');
      composerDrafts.set('box', 'the first');
      await render({ projectId: 'project-1' });
      await act(async () => draft.setPending([file as never]));
      await send();
      await vi.waitFor(() => expect(draft.creating).toBe(false));
      return draft;
    };
    const again = async (draft: ReturnType<typeof composerDrafts.forKey>) => { await send(); await vi.waitFor(() => expect(draft.creating).toBe(false)); };

    it('sent again until it goes, one agent is left', async () => {
      const draft = await failOnce();
      mocks.sendMessage.mockReset().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
      await again(draft);
      expect(mocks.archiveSession).not.toHaveBeenCalled();
      await again(draft);
      const [first, second, third] = madeAs().map(({ id }) => id);
      expect(mocks.sendMessage.mock.calls.map(([message]) => message.sessionId)).toEqual([second, third]);
      expect(mocks.archiveSession.mock.calls).toEqual([[first], [second]]);
      expect([draft.prompt, draft.pending]).toEqual(['', []]);
    });

    it('starts with the permission picked since', async () => {
      const draft = await failOnce();
      await pickAsk();
      await again(draft);
      expect(madeAs().map(({ permissionMode }) => permissionMode)).toEqual(['full-access', 'read-only']);
    });

    it.each([
      ['something was said to it since', { ok: true, value: { turns: [{ id: 't', items: [] }], hasOlder: false } }],
      ['its record cannot be read', { ok: false, error: { code: 'unreachable', message: 'offline' } }],
    ])('keeps the first agent when %s', async (_why, record) => {
      const draft = await failOnce();
      mocks.sessionSnapshot.mockResolvedValue(record);
      await again(draft);
      expect(mocks.createSession).toHaveBeenCalledTimes(2);
      expect(mocks.archiveSession).not.toHaveBeenCalled();
    });

    it.each([
      ['a message to it still waits on this computer', () => { outbox.waiting = [madeAs()[0]!.id]; }],
      ['what waits on this computer cannot be told', () => { outbox.available = false; }],
      ['a message to it waits on its machine', () => {
        mocks.sessionSnapshot.mockResolvedValue({ ok: true, value: { turns: [], hasOlder: false, queuedPrompts: [{ id: 'q', text: 'said to the first' }] } });
      }],
    ])('keeps the first agent when %s', async (_why, arrange) => {
      const draft = await failOnce();
      arrange();
      try { await again(draft); } finally { outbox.waiting = []; outbox.available = true; }
      expect(mocks.createSession).toHaveBeenCalledTimes(2);
      expect(mocks.archiveSession).not.toHaveBeenCalled();
    });

    it('sends what was in the box when it was sent again: what is written or attached after that stays', async () => {
      const draft = await failOnce();
      let answer!: (record: unknown) => void;
      mocks.sessionSnapshot.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      mocks.sendMessage.mockClear();
      const late = { chip: { id: 'late', name: 'late.txt', kind: 'file', mimeType: 'text/plain' }, file: new File(['y'], 'late.txt') };
      await send();
      await act(async () => { draft.setPrompt('the second'); draft.setPending([late as never]); });
      await act(async () => answer(empty));
      await vi.waitFor(() => expect(draft.creating).toBe(false));
      expect(mocks.sendMessage).toHaveBeenCalledOnce();
      expect(mocks.sendMessage.mock.calls[0]![0].text).toContain('the first');
      expect([draft.prompt, draft.pending]).toEqual(['the second', [late]]);
    });

    it('goes back to the box, which says why and keeps what was written since', async () => {
      const draft = await failOnce({ meanwhile: 'the second' });
      expect(mocks.navigate).toHaveBeenLastCalledWith('new-session');
      expect(draft.prompt).toBe('the first\nthe second');
      expect(draft.pending).toEqual([file]);
      expect(draft.deliveryError).not.toBeNull();
    });

    it('leaves the person where they are when they have gone elsewhere', async () => {
      const draft = await failOnce({ elsewhere: true });
      expect(mocks.navigate).not.toHaveBeenCalledWith('new-session');
      expect(draft.prompt).toBe('the first');
    });
  });

  it('is gone with the sent draft: a box nobody picked in starts from the last used one', async () => {
    composerDrafts.set('box', 'touch a file');
    await render({ projectId: 'project-1' });
    await pickAsk();
    await send();
    expect(startedAs('codex')).toBe(ASK.codex);
    expect(composerDrafts.forKey('box').permissionMode).toBeNull();
    await act(async () => remember({ provider: 'codex', permissionMode: 'full-access' }));
    expect(chatComposerProps().selectedPermissionMode).toBe('full-access');
    await render({ projectId: 'project-2' });
    expect(chatComposerProps().selectedPermissionMode).toBe('full-access');
  });

  describe('after changing the agent', () => {
    const change = (id: string) => act(async () => chatComposerProps().onAgentChange?.(id));
    const codexAsk = async () => {
      composerDrafts.set('box', 'touch a file');
      remember({ provider: 'codex' });
      await render({ projectId: 'project-1', preferredProvider: undefined });
      await pickAsk();
    };

    it.each([
      ['pi', 'read-only', 'approval-required'],
      // These two have no tier that asks before everything: the box says which one it is instead.
      ['hermes', 'edit', 'default'],
      ['mimocode', 'edit', 'build'],
    ] as const)('%s shows the tier it starts with: %s', async (id, tier, native) => {
      await codexAsk();
      await change(id);
      expect(chatComposerProps().selectedPermissionMode).toBe(tier);
      expect(Object.keys(chatComposerProps().permissionModeOptions ?? {})).toContain(tier);
      await send();
      expect(startedAs(id)).toBe(native);
    });

    it('the pick comes back with an agent that has it', async () => {
      await codexAsk();
      await change('hermes');
      await change('codex');
      expect(chatComposerProps().selectedPermissionMode).toBe('read-only');
      await send();
      expect(startedAs('codex')).toBe(ASK.codex);
    });
  });

  it('a tier only the chat panel can hold is not used in the terminal', () => {
    const draft = (id: 'pi' | 'antigravity', sessionpageSurface: 'acp' | 'tui') => draftPermissionMode({
      capabilities: pluginRegistry.get(id)!.capabilities as unknown as AgentCapabilities, providerId: id, unattended: false,
      autoApproveByDefault: true, lastStartedConfiguration: null, permissionModeOverride: 'read-only', sessionpageSurface,
    }).permissionMode;
    expect([draft('pi', 'acp'), draft('antigravity', 'acp')]).toEqual(['read-only', 'read-only']);
    expect([draft('pi', 'tui'), draft('antigravity', 'tui')]).toEqual(['full-access', 'edit']);
  });
});
