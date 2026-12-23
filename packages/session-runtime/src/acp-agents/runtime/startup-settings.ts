import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import type {
  AcpSetModelOptionError,
  AcpStartSessionError,
  InvalidStateError,
  SetConfigFailedError,
} from '@gugu/session-core/acp';
import { acpErr, isAutoApproveIntent, platformModelIdFromRuntimeOption, runtimeOptionForPlatformModelId } from '@gugu/session-core/acp';
import type { Err, Result, SerializedError } from '@gugu/session-shared';
import { ok, toSerializedError } from '@gugu/session-shared';
import type { LiveSettingApplyResult } from '../session/cell-deps';
import type { SessionRecord, StartupNotice, StartupSettingDimension } from './session-manager-record';
import { applyConfiguredPermissionMode } from './startup-permission-mode';
import { withExplanation } from '../connection/acp-agent-connection';
import type { AcpRuntimeDeps, AcpStartInput } from './types';

/** What the startup-settings steps read from the session manager. */
export type StartupSettingsDeps = Pick<AcpRuntimeDeps, 'agentHost' | 'logger'> & {
  currentRecord(sessionId: string): SessionRecord | undefined;
};

const LATE_MODEL_DIMENSION_WAIT_MS = 30_000;
const LATE_MODEL_DIMENSION_POLL_MS = 100;

/**
 * A harness that publishes its model option after `session/new` (`catalogModelsInConfigUpdate`) is not ready for a
 * model or a first prompt until then: Kiro waits 5s for its model registry and fails the turn past that (measured over
 * a slow proxy, where the list took 7.6s). The bound only stops a harness that never publishes from holding the session
 * shut; the session then opens and whatever is still wrong surfaces as that harness's own error on the first turn.
 * A process that dies meanwhile fails the start at once, and a start abandoned meanwhile stops waiting.
 */
async function awaitLateModelDimension(deps: StartupSettingsDeps, record: SessionRecord, input: AcpStartInput): Promise<void> {
  if (!deps.agentHost.resolveAcp(input.providerId)?.behavior.catalogModelsInConfigUpdate) return;
  const deadline = Date.now() + LATE_MODEL_DIMENSION_WAIT_MS;
  while (!record.cell.hasConfigTarget('model')) {
    if (record.startupProcessExit) {
      throw new Error(`The agent process exited during startup (code ${String(record.startupProcessExit.exitCode)})`);
    }
    if (record.closing || deps.currentRecord(input.sessionId) !== record) return;
    if (Date.now() >= deadline) {
      deps.logger.warn('SessionManager: harness did not publish its model option in time', {
        sessionId: input.sessionId,
        providerId: input.providerId,
      });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, LATE_MODEL_DIMENSION_POLL_MS));
  }
}

/**
 * The startup settings of a provider session — new, loaded or forked alike. When the adapter takes initial config
 * values on its setup request (`initialConfigMeta`), the session already answered in this state and each step only
 * confirms it; otherwise each step sets its value.
 *
 * On failure `step` names the setting that failed; the caller tears the start down.
 */
export async function applyStartupSettings(
  deps: StartupSettingsDeps,
  record: SessionRecord,
  input: AcpStartInput,
  origin: 'new-session' | 'existing-provider-session',
  providerConfigOptions?: readonly SessionConfigOption[] | null
): Promise<
  | { ok: true; notices: StartupNotice[] }
  | { ok: false; step: StartupSettingDimension; result: Err<InvalidStateError | SetConfigFailedError> }
> {
  const notices: StartupNotice[] = [];
  const model = await applyInitialModel(deps, record, input, origin, providerConfigOptions);
  if (!model.success) return { ok: false, step: 'model', result: model };
  if (model.data) notices.push(model.data);
  const effort = await applyInitialEffort(deps, record, input);
  if (!effort.success) return { ok: false, step: 'effort', result: effort };
  if (effort.data) notices.push(effort.data);
  const fast = await applyInitialFastMode(record, input);
  if (!fast.success) return { ok: false, step: 'fast', result: fast };
  const permission = await applyConfiguredPermissionMode(deps, record, input);
  if (permission) notices.push(permission);
  if (input.providerId === 'opencode' && isAutoApproveIntent(input) && !record.cell.canAutoApprove) {
    notices.push({ code: 'full-access-unavailable', detail: 'OpenCode did not confirm Full access. Approval requests will be shown.' });
  }
  return { ok: true, notices };
}

/**
 * Assert the model the conversation record names on this session (spec provider-blocker, #5047;
 * spec capability-bundle, #6196). This is the **one** place a start makes the provider run the
 * recorded model; the host hands both halves of the record in:
 *
 * - `input.model` — a harness-native id (the user's own model), or, with an API key connection
 *   that names its model through the process environment, the connection's model name
 *   (`runContext.customModel.model`) — asserted using the connection's native option when provided.
 * - `input.platformModel` — the Gugu platform model this start pinned (canonical id). Its wire
 *   form is taken from the list the live session itself advertises (`gugu-platform/<id>` on
 *   pi / opencode, the bare id where nothing is advertised — copilot), never spelled here.
 *
 * The spawn alone does not decide the model of a session the provider already has: pi and
 * copilot restore the model from their own session memory on `session/load`, whatever the
 * process was spawned with (#6196, measured on mac1). So on an existing provider session the
 * platform model is asserted too. Two cases where there is nothing to assert, both read from
 * declarations/facts rather than from which harness this is:
 * - a brand-new provider session has no memory to override the spawn;
 * - a model dimension declared `reload-session` is, by that declaration, carried by the spawn
 *   on resume (qwen follows its process env) and has no live setter to assert through.
 *
 * A rejected model ends the start — never a warning. But the two ways it can fail carry
 * different evidence, and only one of them proves the session would run the WRONG model:
 *
 * - **The provider exposes no model dimension at all.** On a NEW session that is the #5047
 *   failure: the session would start on whatever the provider defaults to while the product
 *   goes on showing the chosen model, and the only symptom the user gets is a turn that never
 *   answers. On a session the provider ALREADY has (`session/load`, `session/fork`) it proves
 *   nothing: that session carries the model it was created with, so a missing dimension means
 *   "cannot re-assert", not "diverged" — and refusing to reopen it would break a healthy
 *   conversation over a reading that never disagreed with us. Measured both ways on mac1:
 *   claude re-advertises the dimension on load and resumes through this path, while the Gugu
 *   codex bridge never advertises it at all (#5050).
 * - **The provider refuses the id.** That is a live rejection of this exact model, and it
 *   fails the start on every path — the id is no more applicable to an existing session than
 *   to a new one.
 *
 * The provider's own reason travels in the error so the surface can show it verbatim and offer
 * the platform-model exit.
 */
/** `pinned`: the model the person picked on their own connection; nothing else may run in its place. */
type ModelTarget = { kind: 'assert'; requested: string; wireValue: string; pinned?: true } | { kind: 'already-running' };

async function applyInitialModel(
  deps: StartupSettingsDeps,
  record: SessionRecord,
  input: AcpStartInput,
  origin: 'new-session' | 'existing-provider-session',
  /** provider 在 `session/new` / `session/load` 应答里报的那份目录,用来说出「现在跑的是什么」。 */
  providerConfigOptions?: readonly SessionConfigOption[] | null
): Promise<Result<StartupNotice | null, InvalidStateError | SetConfigFailedError>> {
  await awaitLateModelDimension(deps, record, input);
  record.startupSettingsSealed.add('model');
  const chosen = record.startupSettings.model;
  // 启动期间用户选过 ⇒ 断言他选的那个(渲染层递来的就是线上值,与活会话热切同一份)。
  const target = chosen !== undefined
    ? { kind: 'assert' as const, requested: chosen, wireValue: chosen }
    : recordedModelTarget(deps, record, input, origin);
  if (!target) return ok(null);
  if (target.kind === 'already-running') return ok(null);
  const requested = target.requested;
  const hasModelTarget = record.cell.hasConfigTarget('model');
  if (!hasModelTarget && origin === 'new-session') {
    // No setting operation can run without a model dimension. Keep the
    // provider-created session without manufacturing a failed live mutation.
    return ok({
      code: 'model-unavailable',
      detail: `${requested}: Provider '${input.providerId}' does not expose model configuration`,
    });
  }
  if (!hasModelTarget && origin === 'existing-provider-session') {
    // ❌ 不是把失败软化掉:这条路上「维度缺席」根本不是一次失败读数 —— provider 自己那条会话
    //    带着它创建时的模型,咕咕只是没法再断言一次。响亮记一行说清放行的理由,❌ 不复用
    //    「failed to apply initial model」那句(它现在专指真失败)。
    deps.logger.warn(
      'SessionManager: provider exposes no model dimension on an existing session; the recorded model cannot be re-asserted, it runs what the provider restored',
      {
        sessionId: input.sessionId,
        providerId: input.providerId,
        model: requested,
      }
    );
    return ok(null);
  }
  // `cell.setConfigOption` 走 dispatchFor,机器给出预期外的错误类型时它是**抛**而不是返回 ——
  // 这里就地收成同一条结构化失败。load/session-new 的恢复边界在上层统一 fail-loud,
  // 不允许把一次恢复失败改写成另一条 provider 会话。
  let result: Result<LiveSettingApplyResult, AcpSetModelOptionError>;
  try {
    result = await record.cell.setConfigOption('model', target.wireValue, { startupOnly: true });
  } catch (error) {
    result = acpErr.setConfigFailed(toSerializedError(error));
  }
  if (chosen !== undefined) record.startupSettingOutcomes.model = result;
  if (result.success) {
    // provider 收下了一个它目录里确实有的 id 却停在别处 ⇒ 用户选的和实际在跑的不是一个东西。
    // ⚠️ 别名被规范化(`opus` → `opus[1m]`)**不在此列** —— 见 cell.ts `wasSubstituted` 抬头。
    const applied = result.data as { substituted?: string; effectiveValue?: string };
    if (applied.substituted) {
      return ok({
        code: 'model-substituted' as const,
        detail: `requested '${applied.substituted}', provider is running '${applied.effectiveValue ?? 'unknown'}'`,
        ...(applied.effectiveValue !== undefined ? { effectiveValue: applied.effectiveValue } : {}),
      });
    }
    return ok(null);
  }
  // invalid_state 是会话**生命周期**的事实(这条会话已经不在了),不是配置问题 —— 原样上抛。
  if (result.error.type !== 'set_config_failed') {
    if (result.error.type === 'invalid_state') return result as Result<never, InvalidStateError>;
  }
  // The connection's own model was refused (a relay that does not offer it): no other model may run in its place and
  // bill the user. The model the engine reports is no way out: after a switch from another provider it is that
  // provider's, and this connection refuses it too. The session opens; the refused setting keeps blocking prompts with
  // the provider's own sentence, so the next message fails through the ordinary error path until another model is chosen.
  if (target.kind === 'assert' && target.pinned) {
    deps.logger.warn('SessionManager: the connection model was refused; prompts stay blocked until another model is chosen', {
      sessionId: input.sessionId, providerId: input.providerId, model: target.wireValue, origin, error: result.error,
    });
    // No startup notice: `model-unavailable` says the engine's default took over, which is exactly what did not happen.
    // The blocked prompt carries the provider's sentence ("Unknown model ID: …") through the ordinary error path.
    return ok(null);
  }
  return confirmStartupFallbackModel(deps, record, input, origin, requested, target.wireValue, result.error, providerConfigOptions);
}

async function confirmStartupFallbackModel(
  deps: StartupSettingsDeps,
  record: SessionRecord,
  input: AcpStartInput,
  origin: 'new-session' | 'existing-provider-session',
  requested: string,
  wireValue: string,
  error: AcpSetModelOptionError,
  providerConfigOptions: readonly SessionConfigOption[] | null | undefined,
): Promise<Result<StartupNotice | null, InvalidStateError | SetConfigFailedError>> {
  const cause: SerializedError = error.cause?.message
    ? error.cause
    : { name: error.cause?.name ?? error.type, message: error.message ?? error.type };
  const explanation = deps.agentHost.resolveAcp(input.providerId)?.behavior.explainError?.(cause);
  const explainedCause = withExplanation(cause, explanation);
  // ⚠️ 这里**曾经**是 `return acpErr.initialModelUnappliable(...)`,即「模型落不下去 ⇒ 整条会话
  //    起不来」(#5047)。那条裁决在 owner 2026-09-19 被推翻:「任何 bug 都不应该让会话打不开」。
  //    而它本来想守的不变量是「界面显示的模型 == 实际在跑的模型」—— 那条不变量由**说实话**来守,
  //    不是由杀掉会话来守:会话照常开在 provider 自己的默认模型上,转录里一行说清现在跑的是什么。
  //    spec `session-always-openable` / `session-history-replay`「『打不开』不是一种可接受的降级形态」。
  // ❌ 别再改回 fail —— 这是同一条裁决在本仓的第三个落点(前两个:`session/load` 失败、
  //    `providerSessionState === 'missing'` 时的读库早返回)。
  deps.logger.warn('SessionManager: initial model cannot be applied; confirming the provider current model', {
    sessionId: input.sessionId,
    providerId: input.providerId,
    model: wireValue,
    origin,
    error: error,
  });
  const effective = currentModelValue(providerConfigOptions);
  if (!effective) {
    return acpErr.initialModelUnappliable(input.providerId, requested, explainedCause);
  }
  // The rejected setting blocked prompts in the cell. Confirm a usable model
  // through the same setting authority so the block is cleared by a real ack.
  const confirmed = await record.cell.setConfigOption('model', effective, { startupOnly: true });
  if (!confirmed.success) {
    if (confirmed.error.type === 'invalid_state') return confirmed as Result<never, InvalidStateError>;
    return acpErr.setConfigFailed(confirmed.error.cause ?? {
      name: confirmed.error.type,
      message: confirmed.error.message ?? confirmed.error.type,
    });
  }
  if (confirmed.data.status !== 'applied') {
    return acpErr.setConfigFailed({
      name: 'LiveSettingUnconfirmed',
      message: `Provider has not applied startup model '${effective}' (${confirmed.data.status})`,
    });
  }
  return ok({
    code: 'model-unavailable' as const,
    detail: `${requested}: ${explainedCause.message ?? explainedCause.name}`,
    // The person's only clue to fixing it themselves (Claude: their settings exclude the model), shown on the row.
    ...(explanation ? { explanation } : {}),
    effectiveValue: confirmed.data.effectiveValue,
  });
}

function ownRecordedModelTarget(
  record: SessionRecord,
  input: AcpStartInput,
): ModelTarget | null {
  if (!input.model) return null;
  // #2507 API Key connections name their model in the spawn environment. Whether the process then runs it is the
  // provider's to report: agy acp lists the gateway's whole catalog and defaults to its first entry. A provider that
  // knows how it addresses the connection's model names it as `runtimeOption` (agy: the gateway's own model id;
  // opencode: `<connection>/<model>`), and that value is asserted, so a model the provider does not offer is refused
  // out loud. Otherwise the live model option decides — the option whose id or name is the connection's model is
  // asserted by the provider's own id, or is already running. No such option = the provider spells ids its own way
  // (qwen `$runtime|openai|<name>(openai)`) and the environment is all there is: setting the bare name would only be
  // refused and raise a false "model unavailable".
  const customModel = input.runContext?.customModel;
  if (customModel?.model === input.model) {
    const options = record.cell.config.modelOptions;
    // A resumed session can report the previous provider with the same display name.
    const wireValue = customModel.runtimeOption
      ?? options?.available.find((option) => option.id === input.model || option.name === input.model)?.id;
    if (!wireValue) return null;
    if (options?.selected === wireValue) return { kind: 'already-running' };
    return { kind: 'assert', requested: input.model, wireValue, pinned: true };
  }
  // The setup request may already have carried it (`initialConfigMeta`): nothing to send then.
  if (record.cell.config.modelOptions?.selected === input.model) return { kind: 'already-running' };
  return { kind: 'assert', requested: input.model, wireValue: input.model };
}

/**
 * 会话记录要这条会话跑的那个模型,以及**这一次**要不要、用什么值去断言它。见 `applyInitialModel` 抬头。
 *
 * `already-running` = 活会话自报的当前值已经就是它(寻址换算后相等),不必再发一次 RPC。
 */
function recordedModelTarget(
  deps: StartupSettingsDeps,
  record: SessionRecord,
  input: AcpStartInput,
  origin: 'new-session' | 'existing-provider-session',
): ModelTarget | null {
  const platformModel = input.platformModel;
  if (platformModel && input.model) {
    // 两半同时在场 = 会话记录自相矛盾(宿主按记录只给一半,见 host 的 `SessionInjectionFacts.model`)。
    // spawn 已经按平台那一半签了凭据、连了网关 ⇒ 自己的那个 id 在这条进程上够不着;断言平台那一半,并响亮记下矛盾。
    deps.logger.error('SessionManager: start input names both a platform model and an own model; asserting the platform one the spawn pinned', {
      sessionId: input.sessionId,
      providerId: input.providerId,
      platformModel,
      model: input.model,
    });
  }
  // 自己的模型:只有这一步把它落进会话 —— 新会话与续接一律断言(spawn 不带它)。
  if (!platformModel) return ownRecordedModelTarget(record, input);
  // 平台模型:spawn 的注入已经带着它,只有续接一条带会话记忆的 provider 会话时才可能被顶掉。
  if (origin === 'new-session') return null;
  const declared = deps.agentHost.get(input.providerId)?.capabilities.acp.liveSettings?.model;
  if (declared?.channel === 'reload-session') return null;
  if (!declared || declared.channel === 'unsupported') {
    // 没有活通道就断言不了 —— 响亮记一行,❌ 不假装断言过。这条会话跑的是 provider 恢复出来的那个。
    deps.logger.warn(
      'SessionManager: provider declares no live model setting; the platform model pinned at spawn cannot be re-asserted on the resumed session',
      { sessionId: input.sessionId, providerId: input.providerId, model: platformModel },
    );
    return null;
  }
  const modelOptions = record.cell.config.modelOptions;
  const current = modelOptions?.selected;
  if (current && platformModelIdFromRuntimeOption(current, [platformModel]) === platformModel) {
    return { kind: 'already-running' };
  }
  const advertised = modelOptions?.available.map((option) => option.id) ?? [];
  // 报不出寻址形式就交规范 id:provider 不认会响亮拒,下面那条「说实话」的路径接住 —— ❌ 不在这里拼前缀。
  const wireValue = runtimeOptionForPlatformModelId(platformModel, advertised) ?? platformModel;
  return { kind: 'assert', requested: platformModel, wireValue };
}

/**
 * provider 自己报的那个模型值 —— 「现在跑的是什么」这句话的唯一来源,❌ 不猜、❌ 不拿
 * 插件里那张静态表顶替(那张表是给说不上 ACP 的路径用的,活目录读得到时以活目录为准)。
 *
 * 取自 `session/new` / `session/load` 的应答:设置那一步失败时它没被改动过,所以它就是
 * 这条会话此刻真正跑着的那个。读不到就返回 undefined —— 行上退回「引擎的默认模型」这句话,
 * ❌ 不编一个 id 出来。
 */
function currentModelValue(
  configOptions: readonly SessionConfigOption[] | null | undefined
): string | undefined {
  const option = configOptions?.find((entry) => entry.id === 'model');
  const value = (option as unknown as { currentValue?: unknown } | undefined)?.currentValue;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Apply the effort level chosen in the composer before this session existed.
 *
 * Runs after the model is set, never before: the agent re-advertises its thought_level
 * options per model (Claude Code's list is literally described as "Available effort
 * levels for this model"), so setting effort first can target the outgoing model's list.
 *
 * A rejected level must not hold the session: the cell blocks every queued prompt until a
 * setting is confirmed, so a bare warn left the first prompt queued forever with nothing on
 * screen (#6199: codex rejected `ultra` for glm-5.3, zero gateway requests). Same shape as
 * the model: confirm the level the provider reports it is running through the same setting
 * authority (a real ack clears the block) and say so in the transcript. If the provider
 * reports no current level there is nothing true to confirm ⇒ the start fails loud.
 */
async function applyInitialEffort(
  deps: StartupSettingsDeps,
  record: SessionRecord,
  input: AcpStartInput
): Promise<Result<StartupNotice | null, InvalidStateError | SetConfigFailedError>> {
  record.startupSettingsSealed.add('effort');
  const chosen = record.startupSettings.effort;
  const effort = chosen ?? input.effort;
  if (!effort) return ok(null);
  if (!record.cell.config.efforts) {
    // The provider reports no effort dimension for this session, so there is no request to
    // send (a startup attempt would fail before reaching it and still hold the cell). The level
    // is not applied; the session runs at the provider's own depth.
    deps.logger.warn('SessionManager: provider exposes no effort dimension; initial effort not applied', {
      sessionId: input.sessionId,
      providerId: input.providerId,
      effort,
    });
    return ok(null);
  }
  const levels = record.cell.config.efforts;
  if (deps.agentHost.get(input.providerId)?.capabilities.effort?.kind === 'model-catalog'
      && !levels.available.some(option => option.id === effort)) {
    deps.logger.warn('SessionManager: the current model does not offer the initial effort', { sessionId: input.sessionId, effort, selected: levels.selected });
    return ok(levels.selected ? { ...effortUnavailable(effort, `${effort} not in [${levels.available.map(option => option.id).join(', ')}]`), effectiveValue: levels.selected } : null);
  }
  let result: Result<LiveSettingApplyResult, AcpSetModelOptionError>;
  try {
    result = await record.cell.setConfigOption('effort', effort, { startupOnly: true });
  } catch (error) {
    result = acpErr.setConfigFailed(toSerializedError(error));
  }
  if (chosen !== undefined) record.startupSettingOutcomes.effort = result;
  if (result.success && result.data.status === 'applied') return ok(null);
  if (!result.success && result.error.type === 'invalid_state') {
    return result as Result<never, InvalidStateError>;
  }
  const cause: SerializedError = result.success
    ? { name: 'LiveSettingUnconfirmed', message: `Provider has not applied effort '${effort}' (${result.data.status})` }
    : result.error.cause?.message
      ? result.error.cause
      : { name: result.error.cause?.name ?? result.error.type, message: result.error.message ?? result.error.type };
  return confirmStartupFallbackEffort(deps, record, input, effort, cause);
}

async function confirmStartupFallbackEffort(
  deps: StartupSettingsDeps,
  record: SessionRecord,
  input: AcpStartInput,
  effort: string,
  cause: SerializedError,
): Promise<Result<StartupNotice | null, InvalidStateError | SetConfigFailedError>> {
  // Only a failed setting operation blocks the cell. A failure raised before it ran (no
  // live-setting channel declared, e.g. copilot) holds nothing: ACP has no way to set the level,
  // so it counts only if the spawn already carried it (copilot's `--effort`, #6218); otherwise
  // the session runs at the provider default.
  if (!record.cell.liveSettingBlock) {
    deps.logger.warn('SessionManager: failed to apply initial effort', {
      sessionId: input.sessionId,
      providerId: input.providerId,
      effort,
      error: cause,
    });
    return ok(null);
  }
  deps.logger.warn('SessionManager: initial effort cannot be applied; confirming the provider current effort', {
    sessionId: input.sessionId,
    providerId: input.providerId,
    effort: effort,
    error: cause,
  });
  const effective = record.cell.config.efforts?.selected ?? undefined;
  if (!effective) return acpErr.setConfigFailed(cause);
  const confirmed = await record.cell.setConfigOption('effort', effective, { startupOnly: true });
  if (!confirmed.success) {
    if (confirmed.error.type === 'invalid_state') return confirmed as Result<never, InvalidStateError>;
    return acpErr.setConfigFailed(confirmed.error.cause ?? {
      name: confirmed.error.type,
      message: confirmed.error.message ?? confirmed.error.type,
    });
  }
  if (confirmed.data.status !== 'applied') {
    return acpErr.setConfigFailed({
      name: 'LiveSettingUnconfirmed',
      message: `Provider has not applied startup effort '${effective}' (${confirmed.data.status})`,
    });
  }
  const confirmedValue = confirmed.data.effectiveValue ?? effective;
  if (confirmedValue === effort) {
    if (record.startupSettings.effort !== undefined) record.startupSettingOutcomes.effort = confirmed;
    return ok(null);
  }
  return ok({ ...effortUnavailable(effort, `${effort}: ${cause.message ?? cause.name}`), effectiveValue: confirmedValue });
}

/** The row names the level not taken in the reader's language (`requestedValue`); `detail` stays the raw fact. */
function effortUnavailable(effort: string, detail: string): StartupNotice {
  return { code: 'effort-unavailable', detail, requestedValue: effort };
}

/** Arm the accepted preference after selecting the model and before any user turn. */
async function applyInitialFastMode(
  record: SessionRecord,
  input: AcpStartInput
): Promise<Result<null, InvalidStateError | SetConfigFailedError>> {
  record.startupSettingsSealed.add('fast');
  const chosen = record.startupSettings.fast;
  if (!record.cell.config.fastMode) return ok(null);
  const value = chosen ?? (input.fastMode === true ? 'on' : 'off');
  const result = await record.cell.setConfigOption('fast', value, { startupOnly: true });
  if (chosen !== undefined) record.startupSettingOutcomes.fast = result;
  if (result.success && result.data.status === 'applied') return ok(null);
  if (!result.success && result.error.type === 'invalid_state') return result as Result<never, InvalidStateError>;
  return acpErr.setConfigFailed({
    name: 'FastModeNotApplied',
    message: `Provider did not confirm startup Fast '${value}'`,
  });
}

/**
 * #6552 会话还在起时来的一次选择。
 *
 * 启动在 `session/new` 之后本来就要设模型 / 强度(新建会话设的是记录里的值)。那一步还没到这一维 ⇒
 * 它设的就是这次选的值:同一步,❌ 不是起完之后再热切一次;排队的消息在那一步之后才出发,
 * 所以第一条消息就跑在选的模型上。等启动落定,把那一步对这个值的应答原样交回去。
 *
 * 那一步已经过了这一维 ⇒ 等启动落定,返回 null,由调用方照活会话去设。
 */
export async function chooseStartupSetting(
  sessionId: string,
  record: SessionRecord,
  starting: Promise<Result<{ providerSessionId: string }, AcpStartSessionError>>,
  dimension: StartupSettingDimension,
  value: string
): Promise<Result<LiveSettingApplyResult, AcpSetModelOptionError> | null> {
  if (record.phase !== 'starting' || record.startupSettingsSealed.has(dimension)) {
    await starting.catch(() => undefined);
    return null;
  }
  record.startupSettings[dimension] = value;
  const started = await starting.catch((error: unknown) =>
    acpErr.initializeFailed(toSerializedError(error))
  );
  if (!started.success) {
    return acpErr.invalidState(`Session ${sessionId} did not start; its ${dimension} was not applied`);
  }
  return (
    record.startupSettingOutcomes[dimension]
    ?? acpErr.setConfigFailed({
      name: 'StartupSettingNotApplied',
      message: `The session started without applying ${dimension} '${value}'`,
    })
  );
}
