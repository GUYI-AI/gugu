import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { AcpProbeRpcClient } from '@gugu/session-core/acp/node';
import { flattenSelectOptions, decodeConfigOptions, withDeclaredCategories } from '@gugu/session-core/acp';
import type { SessionCommandDefinition } from '@gugu/session-core/acp';
import { commandToken, isWithheldCommand } from '@gugu/session-core/acp/commands';
import type { AcpSpawnSpec, HarnessAuthMethod, HarnessCatalogState } from './harness-model-catalog-types';
import { toAvailableModels, toChoices, toCommands, type RawConfigOption } from './harness-model-catalog-options';
import { AcpRpcError, toAuthMethods } from './harness-model-catalog-auth';

type ProbeSessionResponse = {
  sessionId?: string;
  configOptions?: RawConfigOption[];
  models?: { availableModels?: unknown[]; currentModelId?: unknown };
};

function probeInitialization(authenticateWhenAdvertised: AcpSpawnSpec['authenticateWhenAdvertised']) {
  return {
    protocolVersion: 1,
    // 探针一律拒绝反向请求（它不该产生任何副作用），所以这里就得**如实声明 false** ——
    // 声明 true 再 -32601 拒掉，等于骗 adapter 去发一个注定失败的请求：它可能报错，
    // 也可能重试到我们 20s 超时，最后用户等满超时被告知「坏了」。
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      /**
       * 「咕咕能替用户跑一个交互式登录终端」—— 这是**关于咕咕的事实**(`AgentSignInModal`
       * 就是那个终端),不是关于这个探针进程的,所以如实声明 true。
       *
       * ⚠️ 它与上面 `fs` 那两个 false **不同类**,别照着抄成 false:`fs` 的 true 意味着
       *    探针得在**带内**接住 agent 反向发来的读写请求(它一律拒,所以必须报 false);
       *    `auth.terminal` 从不产生任何带内请求 —— 它只决定 agent **advertise 什么**。
       *
       * ⚠️ 少了这一行的后果不是「少一点信息」,而是**看不见**:规范原文
       *    「An Agent may advertise a `terminal` method only when this capability is present」。
       *    2026-08-27 在 d15 上对同一个 adapter 做的差分实测(唯一变量就是这一行):
       *      不声明 → `authMethods: []`
       *      声明   → 两条 `type:"terminal"`,带着 `args:['--cli','auth','login','--claudeai']`
       *               与 `['--cli','auth','login','--console']`
       *    也就是说,「claude 没有登录方式」这个读数一直是我们自己造出来的。
       */
      auth: {
        terminal: true,
        // 声明了「报了就先认证」的家(Antigravity 的网关,#2507)要客户端先举手,它才报那个方法。
        ...(authenticateWhenAdvertised ? { _meta: authenticateWhenAdvertised.clientAuthMeta } : {}),
      },
      /**
       * ⚠️ 这一行**不是**上面 `auth.terminal` 的重复,删掉任何一个都会让一批 harness 变哑。
       *
       * 同一件事,线上有**两套互不相认的门控**:
       *  · 规范的 `clientCapabilities.auth.terminal` —— 新一代 adapter 认它
       *    (咕咕钉的 `@agentclientprotocol/*` 就是这一代);
       *  · Zed 的厂商扩展 `clientCapabilities._meta['terminal-auth']` —— 老一代认它
       *    (opencode / mimocode / 老 `@zed-industries/claude-code-acp` 走这条)。
       *
       * 一手出处(读的是真源码,不是文档转述):`sst/opencode@c2eacd7`
       * `packages/opencode/src/acp/service.ts:102-111`,逐字
       * `if (params.clientCapabilities?._meta?.["terminal-auth"] === true)` 才把
       * `_meta['terminal-auth'] = { command, args, label }` 挂上去。mimocode 是 opencode 的
       * 逐字节 fork,同一道门。
       *
       * 阴性对照(2026-08-27 真起进程):只发 `auth:{terminal:true}` 不发这一行,opencode 与
       * claude-code-acp **双双把 `_meta` 从方法里去掉**,只回裸的 `{description,name,id}` ——
       * 也就是说少了这行,拿到的仍然只是一个名字。
       */
      _meta: { 'terminal-auth': true },
    },
    clientInfo: { name: 'gugu', version: '0' },
  };
}

function probeSessionAuthRequired(error: unknown, initAuthMethods: HarnessAuthMethod[]): HarnessCatalogState | null {
  // 未登录不是「坏了」：协议把该怎么登一并回来了（实测 qwen 就走这条），
  // 界面据此给登录入口，而不是一个点不动的空下拉。
  //
  // 两条判据,都是**结构化字段**,❌ 都不是文案匹配:
  //  · 错误里带 `data.authMethods`(qwen);
  //  · 错误码是 ACP 规定的 `-32000`(kimi)。这个码是协议自己的常量 ——
  //    实测 kimi 0.38.0 打包进去的那份 ACP 库原文:
  //    `static authRequired(data, msg) { return new RequestError(-32e3, 'Authentication required…', data) }`
  //    与 `internalError` 的 -32603、`requestCancelled` 的 -32800 并列,是一张固定的码表。
  //
  // ⚠️ 少了第二条的后果(2026-08-26 MBP 实测):kimi 被判成 `unavailable`,界面说
  //    「读取 Kimi 的模型失败」—— 用户被告知「坏了」,而真相是「去登录就行」;
  //    并且 `auth-required` 专属的第二遍探测不会跑,推理强度那一行跟着一起消失。
  if (!(error instanceof AcpRpcError)) return null;
  const methods = error.authMethods();
  const authByCode = error.isAuthRequiredCode();
  if (!methods && !authByCode) return null;
  return {
    kind: 'auth-required',
    // 错误里的方式最贴近本次拒绝；没有就用 initialize 的。档位由第二遍探测补齐。
    authMethods: methods ?? initAuthMethods,
    efforts: [],
    selectedEffort: null,
  };
}

function hasProbeModelOption(response: ProbeSessionResponse | null): boolean {
  return response?.configOptions?.some((option) => option.category === 'model') ?? false;
}

function probeModelSelection(response: ProbeSessionResponse | null, model: string): { sessionId: string; configId: string; type: 'id'; value: string } | undefined {
  const option = response?.configOptions?.find((o) => o.category === 'model');
  const selected = option?.currentValue ?? response?.models?.currentModelId;
  if (selected === model) return undefined;
  const configId = option?.configId ?? option?.id;
  if (!response?.sessionId || !configId || !toChoices(option).some((o) => o.id === model)) {
    throw new Error(`Cannot select model '${model}' to verify its reasoning levels`);
  }
  return { sessionId: response.sessionId, configId, type: 'id', value: model };
}

function assertConfirmedProbeModel(response: ProbeSessionResponse, model: string): void {
  if (response.configOptions?.find((o) => o.category === 'model')?.currentValue !== model) {
    throw new Error(`Harness did not confirm model '${model}' for reasoning validation`);
  }
}

function probeFastMode(options: RawConfigOption[]) {
  // 档位与模型来自同一份 configOptions —— 顺手取走，不然换源时会把强度控件一起弄丢。
  const fastOption = options.find((o) => o.category === 'model_config' && (o.configId ?? o.id) === 'fast');
  const fastChoices = toChoices(fastOption);
  return fastOption && ['on', 'off'].every((id) => fastChoices.some((choice) => choice.id === id))
    ? { configId: 'fast', selected: typeof fastOption.currentValue === 'string' ? fastOption.currentValue : null, available: fastChoices }
    : undefined;
}

function probeReviewAvailability(reviewOptions: ReturnType<typeof decodeConfigOptions>, reviewPermission: AcpSpawnSpec['reviewPermission']) {
  const filteredReviewOptions = reviewPermission?.filter?.(reviewOptions, { cliVersion: reviewPermission.cliVersion }) ?? reviewOptions;
  const reviewerAvailable = !!reviewPermission && reviewOptions.some(option => option.category === 'mode' && option.type === 'select' && flattenSelectOptions(option.options).some(choice => choice.value === reviewPermission.id));
  const autoReview = !!reviewPermission && filteredReviewOptions.some(option => option.category === 'mode' && option.type === 'select' && flattenSelectOptions(option.options).some(choice => choice.value === reviewPermission.id));
  return { autoReview, reviewerAvailable };
}

function probePermissionModes(reviewOptions: ReturnType<typeof decodeConfigOptions>, reviewPermission: AcpSpawnSpec['reviewPermission']) {
  // Signed out ⇒ auth-required with `initialize`'s login methods. Unknown keeps the list; expired is `withAuthExpiry`'s.
  // The engine's own facts from this session, the same whether or not this account is signed in here.
  const permissionModes = reviewOptions.some(option => option.category === 'mode' && option.type === 'select')
    ? { permissionModes: reviewOptions.flatMap(option => option.category === 'mode' && option.type === 'select' ? flattenSelectOptions(option.options).map(choice => ({ id: choice.value, name: choice.name, ...(choice.description ? { description: choice.description } : {}) })) : []) }
    : {};
  const cliVersion = reviewPermission?.cliVersion ? { cliVersion: reviewPermission.cliVersion } : {};
  return { permissionModes, cliVersion };
}

function probeSessionCatalog(response: ProbeSessionResponse | null, modelSource: AcpSpawnSpec['modelSource'],
  reviewPermission: AcpSpawnSpec['reviewPermission'], liveSettings?: AcpSpawnSpec['liveSettings']) {
  // The depth and permission options however the provider files them, as the live session reads them.
  const options = withDeclaredCategories(response?.configOptions ?? [], liveSettings);
  const fastMode = probeFastMode(options);
  const reviewOptions = decodeConfigOptions(options);
  const filtered = probeReviewAvailability(reviewOptions, reviewPermission);
  const effortOption = options.find((o) => o.category === 'thought_level');
  const efforts = toChoices(effortOption);
  const selectedEffort = typeof effortOption?.currentValue === 'string'
    ? effortOption.currentValue
    : null;

  const modelOption = options.find((o) => o.category === 'model');
  const configModels = toChoices(modelOption);
  const reportedModels = toAvailableModels(response?.models?.availableModels);
  const models = modelSource === 'config-options' && configModels.length > 0
    ? configModels
    : [...configModels, ...reportedModels.filter((model) => !configModels.some((known) => known.id === model.id))];
  const review = probePermissionModes(reviewOptions, reviewPermission);
  return { fastMode, ...filtered, efforts, selectedEffort, modelOption, models, ...review };
}

function probeSelectedModel(response: ProbeSessionResponse | null, modelOption: RawConfigOption | undefined): string | null {
  return typeof modelOption?.currentValue === 'string'
    ? modelOption.currentValue
    : typeof response?.models?.currentModelId === 'string'
      ? response.models.currentModelId
      : null;
}

function probeRequiresSignIn(signIn: Awaited<ReturnType<NonNullable<AcpSpawnSpec['readSignIn']>>> | undefined): boolean {
  return signIn?.kind === 'unauthenticated' && signIn.reason !== 'expired';
}

/**
 * 只够用来问一次模型清单的 ACP 客户端。
 *
 * ❌ 不复用 session-runtime 那套连接池：那是给有生命周期的会话用的（客户端回调、权限往返、
 * 复用与保活）。探针没有会话，借它的生命周期语义只会把两件事绑死。
 */
export class AcpProbeClient extends AcpProbeRpcClient {
  constructor(child: ChildProcessWithoutNullStreams, private readonly withheldCommands?: AcpSpawnSpec['withheldCommands']) {
    super(child, payload => new AcpRpcError(payload), (method, params) => {
      if (method !== 'session/update') return;
      const update = (params as { update?: { sessionUpdate?: unknown; configOptions?: RawConfigOption[]; availableCommands?: unknown } } | undefined)?.update;
      if (update?.sessionUpdate === 'config_option_update') this.onConfigUpdate(update.configOptions ?? []);
      // A full list each time (ACP): the latest one heard is the harness's list.
      if (update?.sessionUpdate === 'available_commands_update') this.advertisedCommands = toCommands(update.availableCommands);
    });
  }

  private advertisedCommands: SessionCommandDefinition[] | null = null;

  private updatedConfigOptions: RawConfigOption[] = [];
  private modelOptionsArrived?: () => void;

  private onConfigUpdate(options: RawConfigOption[]): void {
    this.updatedConfigOptions = options;
    if (options.some((option) => option.category === 'model')) this.modelOptionsArrived?.();
  }

  /** Never arriving is the probe's existing stall (`watchForInactivity`), not a timer of its own. */
  private async modelOptionsFromUpdate(): Promise<RawConfigOption[]> {
    if (!this.updatedConfigOptions.some((option) => option.category === 'model')) {
      await new Promise<void>((resolve) => { this.modelOptionsArrived = resolve; });
    }
    return this.updatedConfigOptions;
  }

  async readCatalog(
    cwd: string,
    sessionMeta?: Record<string, unknown>,
    model?: string,
    modelsInConfigUpdate?: boolean,
    authenticateWhenAdvertised?: AcpSpawnSpec['authenticateWhenAdvertised'],
    readSignIn?: AcpSpawnSpec['readSignIn'],
    modelSource?: AcpSpawnSpec['modelSource'],
    reviewPermission?: AcpSpawnSpec['reviewPermission'],
    liveSettings?: AcpSpawnSpec['liveSettings'],
  ): Promise<HarnessCatalogState> {
    const initialized = await this.request('initialize', probeInitialization(authenticateWhenAdvertised));
    this.send({ jsonrpc: '2.0', method: 'initialized', params: {} });

    // `initialize` 的响应里就带着登录方式(ACP `InitializeResponse.authMethods`)。
    // 收着它:有的 harness 在 `session/new` 的错误里**不**重复一份(kimi 就是),
    // 那时这份就是「去哪登」的唯一来源。
    const initAuthMethods = toAuthMethods(
      (initialized as { authMethods?: unknown } | null)?.authMethods
    );
    // 报了 = 这条进程带着选中的连接起(agy 的网关只在连接给了上线开关时才报);与真会话一样,开会话前认证一次。
    if (authenticateWhenAdvertised && initAuthMethods.some((method) => method.id === authenticateWhenAdvertised.methodId)) {
      await this.request('authenticate', { methodId: authenticateWhenAdvertised.methodId });
    }

    let created: unknown;
    try {
      created = await this.request('session/new', { cwd, mcpServers: [], ...(sessionMeta ? { _meta: sessionMeta } : {}) });
    } catch (error) {
      const required = probeSessionAuthRequired(error, initAuthMethods);
      if (required) return required;
      throw error;
    }

    let response = created as ProbeSessionResponse | null;
    if (modelsInConfigUpdate && !hasProbeModelOption(response)) {
      response = { ...response, configOptions: await this.modelOptionsFromUpdate() };
    }
    // Read the requested model's axis in this disposable session, never the default model's axis.
    if (model) {
      const selection = probeModelSelection(response, model);
      if (selection) {
        const updated = await this.request('session/set_config_option', selection) as { configOptions?: RawConfigOption[] };
        response = { ...response, configOptions: updated.configOptions };
        assertConfirmedProbeModel(response, model);
      }
    }
    const { fastMode, autoReview, reviewerAvailable, efforts, selectedEffort, modelOption, models, permissionModes, cliVersion } =
      probeSessionCatalog(response, modelSource, reviewPermission, liveSettings);
    const signIn = await readSignIn?.();
    if (probeRequiresSignIn(signIn)) return { kind: 'auth-required', authMethods: initAuthMethods, efforts, selectedEffort, ...permissionModes, reviewerAvailable, ...cliVersion, ...this.commandsOf(created) };
    if (models.length === 0) {
      // 这家 harness 说了 ACP，但没有模型选择这回事。不是错误，就是没得选。
      return { kind: 'ready', models: [], selected: null, efforts, selectedEffort, ...this.commandsOf(created) };
    }
    return {
      kind: 'ready',
      models,
      selected: probeSelectedModel(response, modelOption),
      efforts,
      selectedEffort,
      ...permissionModes,
      autoReview, reviewerAvailable,
      ...cliVersion,
      ...(fastMode ? { fastMode } : {}),
      ...this.commandsOf(created),
    };
  }

  /** The probe session's commands: its latest update, else the list `session/new` answered with; none heard = absent. */
  private commandsOf(created: unknown): { commands?: SessionCommandDefinition[] } {
    const commands = (this.advertisedCommands ?? toCommands((created as { availableCommands?: unknown } | null)?.availableCommands))
      .filter(({ name }) => !isWithheldCommand(commandToken(name), this.withheldCommands));
    return commands.length > 0 ? { commands } : {};
  }
}
