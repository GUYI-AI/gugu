import { getPlugin } from '../../agents/plugin-registry';
import { resolveSessionpageSessionIntegration } from '@gugu/session-plugins/agents';
import type { Pty } from '../../pty/pty';
import { ptyOutputActivity } from '../../pty/pty-output-activity';
import { writeHostInput } from '../../pty/terminal-input';
import { log } from '../../../lib/logger';
import type { LifecycleSession } from '../../../../../../src/session/shared/core/sessions/sessions';
import {
  buildPromptInjectionPayload,
  buildSessionpageChatContextBlock,
} from '../../../../../../src/session/shared/prompt-injection';
import { birthChatSeat, localAgentForSession } from '@main/core/sessionpage/sessionpage-session-agent';

function multilineEncodingFor(session: LifecycleSession): 'bracketed-paste' | 'plain' {
  return resolveSessionpageSessionIntegration(session.providerId, 'tui').promptInput?.multiline
    ?? 'bracketed-paste';
}

// Inject only after the TUI has produced output and stayed idle for a beat;
// fixed delays race the agent's startup (auth, sync, model load).
const QUIET_PERIOD_MS = 800;
/** How long a terminal's engine is given to take a message (keys or its native input) before the host stops waiting. */
export const MAX_WAIT_MS = 15_000;
const readyPtys = new WeakSet<Pty>();

/** This spawn's engine, as its hooks tell it: whether it has taken input yet, and the moment it does. */
export type EngineInput = {
  hasTakenInput(): boolean;
  whenInputTaken(): Promise<void>;
  /** It was given a first turn it has not taken yet: until it does, a quiet TUI is not ready for keystrokes. */
  awaitsFirstTurn(): boolean;
};

/**
 * 这条 PTY 的**启动门**:门开之前,写进它的一切消息(首句、排队的消息、用户刚发的)都先等着。
 *
 * 用于「进程起来了、但它要用的东西还没就绪」的家:Antigravity `agy` 在 gugu MCP 送出 `tools/list` 之前
 * 收到的那一轮,模型请求里没有咕咕的工具(2026-09-24 实测)。门由宿主给(sessionpage override 的
 * `startupGate`,来源 = GuguMcpHost 为这条会话的 grant 送出 `tools/list`),❌ 不是 sleep、❌ 不轮询。
 * 进程先退了 ⇒ 门以 `exited` 收场,在等的消息回 not-ready(与 `injectWhenReady` 同一个出口)。
 */
const startupGates = new WeakMap<Pty, Promise<'ready' | 'exited'>>();

export function setPtyStartupGate(pty: Pty, ready: Promise<void>): void {
  const exited = new Promise<'exited'>((resolve) => pty.onExit(() => resolve('exited')));
  const gate = Promise.race([ready.then(() => 'ready' as const), exited]);
  startupGates.set(pty, gate);
  void gate.then(() => {
    if (startupGates.get(pty) === gate) startupGates.delete(pty);
  });
}

/** 门开(或进程退出)之后再跑 `next`;没有门就直接跑。 */
function afterStartupGate<T>(pty: Pty, next: () => Promise<T>, onExited: () => T): Promise<T> {
  const gate = startupGates.get(pty);
  if (!gate) return next();
  return gate.then((outcome) => (outcome === 'exited' ? onExited() : next()));
}

/**
 * 「这条 PTY 已经过了启动期」是一个**粘性事实**:一旦成立就永远成立(启动只发生一次)。
 * 成立之后普通消息一律直接写 —— 回合正在刷屏时也不等静默,那是 spec keystroke-injection
 * 「普通消息不等待输出静默、不猜回合边界」那一句。
 *
 * ⚠️ 这个事实**怎么算出来的**是 #5558 的全部内容。从前它只有一条来路:「本进程已经成功注入过一次」。
 * 而 pi / copilot 这类 `prompt.kind: 'argv'` 的腿,首句是**命令行参数**递进去的、根本不经过注入器
 * ⇒ 这条来路永远不发生 ⇒ 用户从聊天页说的第一句话,就成了这条 PTY 上的第一条注入。
 * 那时 TUI 早已画完、正停在输入框等输入,于是下面那道门去等一个**不会再来的** `onData`,
 * 一直等到 `MAX_WAIT_MS` 才写出去。mac1 实测:pi 15 348ms、copilot 15 314ms(两家各自的第一条注入),
 * 而第二条起 215~367ms。
 *
 * ⇒ 它的来路是两个**引擎自己给出的**事实,不是谁先注入一次:
 *  ① PTY 出过字、且此刻已经静了 ≥ QUIET_PERIOD_MS(`pty-output-activity.ts`,spawn 同一回合起就在记)——
 *     TUI 画完、停在输入框;
 *  ② 这一发的引擎经 hook 报过一次开轮(`EngineInput`,即 `LocalSessionAdmission`)—— 它已经收下过一次输入。
 *     首句随命令行进去(qwen `-i`、copilot `-i`…)而 agent 正忙时,转圈动画一直在出字,①永远不成立,
 *     忙时第一条群消息就在下面那道门里等满 `MAX_WAIT_MS`(mac1 实测 15.2 s,闲时 0.2 s)。
 *     这个开轮可能**晚于**消息交到这里(Qwen 的 SessionStart 与 UserPromptSubmit 是两个 hook),
 *     所以已经在下面那道门里等着的消息也要被它叫醒(`injectWhenReady`)。
 *  ③ 反过来:这一发带着首句起、引擎报得出 start 而还没报 ⇒ ①不算数(`awaitsFirstTurn`)。TUI 画完、在收下
 *     命令行首句之前会先静一下,那时打进去的字会在它开轮时被冲掉(OpenCode 1.x 终端还带 `--prompt`、还收键入时
 *     实测 3/3:消息在 +2.1–2.5 s 写进、会话 +3.1–3.6 s 才建,引擎库里没有这条,宿主却已记已读)。只等 start;`MAX_WAIT_MS` 到了 start 还没来 ⇒
 *     这条按「接收前就被拒」失败、对用户显形,❌ 不盲写(引擎可能根本没起来,写进去还会记成已读)。
 * ❌ 不缩 `MAX_WAIT_MS` / `QUIET_PERIOD_MS`:那只是把一个错的等待换成一个错的更小数字。
 */
function hasSettledPastStartup(pty: Pty, engineInput: EngineInput | undefined): boolean {
  if (engineInput?.awaitsFirstTurn()) return false;
  if (readyPtys.has(pty)) return true;
  if (engineInput?.hasTakenInput()) {
    readyPtys.add(pty);
    return true;
  }
  const activity = ptyOutputActivity(pty);
  // `null` = 这条 PTY 一个字节都没出过(写入者从 spawn 起就在看)⇒ 启动期还没结束,交给下面那道门。
  if (!activity) return false;
  if (Date.now() - activity.lastDataAt < QUIET_PERIOD_MS) return false;
  readyPtys.add(pty);
  return true;
}

export function planSystemBootstrap(
  text: string | undefined,
  transport: 'argv' | 'stdin-pipe' | 'keystroke' | 'none',
): { commandText?: string; readyText?: string } {
  if (!text?.trim()) return {};
  if (transport === 'none') {
    throw new Error('system bootstrap requires a declared prompt transport');
  }
  return transport === 'keystroke' ? { readyText: text } : { commandText: text };
}

/**
 * 声明了 `prompt.kind: 'none'` 的那条腿收不了注入的消息 —— 这句话要**指得出路**(#4653)。
 *
 * 三件写进同一句:①这条终端腿收不了注入的消息;②为什么(由 provider 自己声明的 `reason` 逐字
 * 带出来——`none` 有两种成因,无状态一次性引擎和"实测没有非-pty 通道"给出的下一步不一样);
 * ③改用哪条腿。❌ 不在这里按 provider 名字凑文案:那是把一条一般机制换成一张一家一行的表。
 */
export function isNoLocalMessageEncodingError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('declares no local message encoding');
}

function noLocalMessageEncodingError(
  providerId: string,
  promptDelivery: { kind: 'none'; reason?: string },
): Error {
  return new Error(
    `provider ${providerId} declares no local message encoding — this terminal (session-TUI) `
    + 'session cannot receive injected messages'
    + (promptDelivery.reason ? `: ${promptDelivery.reason}` : '.')
    + " Use this harness's ACP leg instead (turn Chat UI on when creating the agent).",
  );
}

type DeliveryPlan = {
  keystroke: boolean;
  submitSequence: string;
  submitDelayMs: number | undefined;
  payload: string;
};

/** The one delivery plan both inject paths use: the error for a provider that cannot take bytes, else how to write. */
function deliveryPlan(session: LifecycleSession, text: string): { error: Error } | DeliveryPlan {
  const plugin = getPlugin(session.providerId);
  const promptDelivery = plugin.capabilities.prompt;
  if (promptDelivery.kind === 'none') {
    return { error: noLocalMessageEncodingError(session.providerId, promptDelivery) };
  }

  const submitSequence = promptDelivery.kind === 'keystroke'
    ? (promptDelivery.submitSequence ?? '\r')
    : '\r';
  const submitDelayMs = promptDelivery.kind === 'keystroke'
    ? promptDelivery.submitDelayMs
    : undefined;

  const payload = buildPromptInjectionPayload({
    text,
    multilineEncoding: multilineEncodingFor(session),
  });
  return { keystroke: promptDelivery.kind === 'keystroke', submitSequence, submitDelayMs, payload };
}

/**
 * Type one message: `beforeAdmission` is asked right before the first byte and again right before the submit key,
 * each time after any wait, so it answers for the moment the bytes go in.
 * The writes go through the PTY's one input entry (`terminal-input.ts`), which keeps the whole message, submit key
 * included, together on the PTY's input queue and refuses it once the PTY no longer takes writes.
 */
function typeMessage(
  args: { pty: Pty; session: LifecycleSession; beforeAdmission?: () => void },
  plan: DeliveryPlan,
): Promise<'accepted' | 'not-ready'> {
  const separationMs = resolveSessionpageSessionIntegration(args.session.providerId, 'tui')
    .terminalInput?.submitSeparationMs ?? 0;
  const admit = args.beforeAdmission;
  return writeHostInput(args.pty, separationMs, async (write) => {
    if (!plan.keystroke) {
      await write(`${plan.payload}${plan.submitSequence}`, admit);
      return;
    }
    const characters = [...plan.payload];
    for (const [index, character] of characters.entries()) await write(character, index === 0 ? admit : undefined);
    if (plan.submitDelayMs && plan.submitDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, plan.submitDelayMs));
    }
    await write(plan.submitSequence, admit);
  }).then((outcome) => (outcome === 'written' ? 'accepted' : 'not-ready'));
}

/** A refusal before any byte (`delivery-rejection.ts`): the delivery fails visibly and is not read. */
function firstTurnNotStartedError(session: LifecycleSession): Error {
  return Object.assign(
    new Error(
      `${getPlugin(session.providerId).metadata.name} did not start the first turn it was given within `
      + `${MAX_WAIT_MS / 1000} s, so this message was not typed in.`,
    ),
    { deliveryRejectedBeforeAdmission: true },
  );
}

function warnInjectFailed(session: LifecycleSession, messageId: string | undefined, error: unknown): void {
  log.warn('SessionProvider: failed to inject ordinary message', {
    providerId: session.providerId,
    sessionId: session.id,
    messageId,
    error: String(error),
  });
}

function injectWhenReady(args: {
  pty: Pty;
  session: LifecycleSession;
  text: string;
  messageId?: string;
  beforeAdmission?: () => void;
  engineInput?: EngineInput;
}): Promise<'accepted' | 'not-ready'> {
  if (!args.text.trim()) return Promise.resolve('accepted');
  // ③ in `hasSettledPastStartup`: while the engine has its first turn to take, quiet output says nothing.
  const quietCounts = !args.engineInput?.awaitsFirstTurn();

  const plan = deliveryPlan(args.session, args.text);
  if ('error' in plan) return Promise.reject(plan.error);

  return new Promise<'accepted' | 'not-ready'>((resolve, reject) => {
    let injected = false;
    let sawAnyOutput = false;
    let quietTimer: ReturnType<typeof setTimeout> | null = null;

    const inject = () => {
      if (injected) return;
      injected = true;
      if (quietTimer) clearTimeout(quietTimer);
      clearTimeout(maxWaitTimer);
      typeMessage(args, plan).then(resolve, (error: unknown) => {
        warnInjectFailed(args.session, args.messageId, error);
        reject(error);
      });
    };

    // The deadline: a quiet window never came, so write anyway — unless the engine was waiting to take a first turn
    // it declares a `start` for and never did. Writing then types into an engine that may not be up at all and
    // records a read for it; the message fails instead, visibly, with nothing written.
    const expire = () => {
      if (quietCounts) {
        inject();
        return;
      }
      if (injected) return;
      injected = true;
      if (quietTimer) clearTimeout(quietTimer);
      reject(firstTurnNotStartedError(args.session));
    };
    const maxWaitTimer = setTimeout(expire, MAX_WAIT_MS);

    // 出过字、但此刻还没静够 ⇒ 静默窗**早就开始计时了**,这里只补**差的那一段**。
    // ⚠️ ❌ 不能把这条臂交给下一个 `onData` 去装:如果刚才那个就是最后一个字节,那个事件**不会再来**,
    //    于是这条消息又落回 `MAX_WAIT_MS`(#5558 那 15 秒的同一个形状,只是窗口窄了 800ms)。
    //    事实在 `pty-output-activity.ts` 里,写入者从 spawn 同一回合起就在记 —— 读它,别重新观察。
    const activity = ptyOutputActivity(args.pty);
    if (activity) {
      sawAnyOutput = true;
      if (quietCounts) {
        quietTimer = setTimeout(inject, Math.max(QUIET_PERIOD_MS - (Date.now() - activity.lastDataAt), 0));
      }
    }

    // The engine's own turn start can land after this message got here: it ends the wait the same way.
    void args.engineInput?.whenInputTaken().then(inject);

    args.pty.onData(() => {
      if (injected) return;
      sawAnyOutput = true;
      if (!quietCounts) return;
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(inject, QUIET_PERIOD_MS);
    });

    args.pty.onExit(() => {
      readyPtys.delete(args.pty);
      if (injected) return;
      injected = true;
      if (quietTimer) clearTimeout(quietTimer);
      clearTimeout(maxWaitTimer);
      log.warn('SessionProvider: PTY exited before ordinary message could be injected', {
        providerId: args.session.providerId,
        sessionId: args.session.id,
        messageId: args.messageId,
        sawAnyOutput,
      });
      resolve('not-ready');
    });
  });
}

export function injectSessionMessageWhenReady(args: {
  pty: Pty;
  session: LifecycleSession;
  message: { id: string; text: string };
  beforeAdmission?: () => void;
  /** This spawn's engine, from its hooks: once it has taken input, startup is over. */
  engineInput?: EngineInput;
}): Promise<{ status: 'not-ready' } | { status: 'accepted'; messageId: string }> {
  return afterStartupGate(
    args.pty,
    () => injectSessionMessagePastGate(args),
    () => ({ status: 'not-ready' as const }),
  );
}

function injectSessionMessagePastGate(args: {
  pty: Pty;
  session: LifecycleSession;
  message: { id: string; text: string };
  beforeAdmission?: () => void;
  engineInput?: EngineInput;
}): Promise<{ status: 'not-ready' } | { status: 'accepted'; messageId: string }> {
  const typed = hasSettledPastStartup(args.pty, args.engineInput)
    ? typeImmediately(args)
    : injectWhenReady({
      pty: args.pty,
      session: args.session,
      text: args.message.text,
      messageId: args.message.id,
      beforeAdmission: args.beforeAdmission,
      engineInput: args.engineInput,
    });
  return typed.then((status) => {
    if (status !== 'accepted') return { status };
    readyPtys.add(args.pty);
    return { status, messageId: args.message.id };
  });
}

function typeImmediately(args: {
  pty: Pty;
  session: LifecycleSession;
  message: { id: string; text: string };
  beforeAdmission?: () => void;
}): Promise<'accepted' | 'not-ready'> {
  const plan = deliveryPlan(args.session, args.message.text);
  if ('error' in plan) return Promise.reject(plan.error);
  return typeMessage(args, plan).catch((error: unknown) => {
    warnInjectFailed(args.session, args.message.id, error);
    throw error;
  });
}

export function injectSystemBootstrapWhenReady(args: {
  pty: Pty;
  session: LifecycleSession;
  text: string;
}): Promise<void> {
  return afterStartupGate(args.pty, () => injectSystemBootstrapPastGate(args), () => undefined);
}

function injectSystemBootstrapPastGate(args: {
  pty: Pty;
  session: LifecycleSession;
  text: string;
}): Promise<void> {
  const context = localAgentForSession(args.session.id, process.env)
    .then((agent) => {
      // #2347 — a refused or pending join leaves no chat on the roster row; the session still names the chat it was
      // created in, unconfirmed, as provisioning does for ACP sessions.
      const seat = birthChatSeat(agent, args.session.bornInChatId)
      return seat ? buildSessionpageChatContextBlock(seat) : ''
    })
    .catch(() => '')
  return context.then((chatBlock) => injectWhenReady({
    ...args,
    text: chatBlock ? `${args.text}\n${chatBlock}` : args.text,
  })).then((status) => {
    if (status === 'accepted') readyPtys.add(args.pty);
  });
}
