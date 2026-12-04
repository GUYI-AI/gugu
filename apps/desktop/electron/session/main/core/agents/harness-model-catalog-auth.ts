import { codexStartupKind, type CodexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs';
import { errorDetail } from '@gugu/session-shared';
import { redactSecrets } from '@gugu/session-shared/logger';
import type { HarnessAuthMethod } from './harness-model-catalog-types';

/**
 * ACP 规定的「要先登录」错误码。
 *
 * 一手出处:各家打包进去的那份 ACP 库里,它与别的码并列写死在一张表上 ——
 * `authRequired → -32000`、`internalError → -32603`、`requestCancelled → -32800`
 * (实测 kimi-code 0.38.0 `dist/main.mjs`,mimocode 的 bundle 里那份 zod 联合也把 -32000
 * 列进了合法错误码)。⇒ 它是协议常量,不是某一家的私货,更不是文案。
 */
const ACP_AUTH_REQUIRED_CODE = -32000;

/**
 * 把协议给的 authMethods 数组归一成 `HarnessAuthMethod`;不是数组就返回空表。
 *
 * ⚠️ 这里从前只取 `id`/`name`/`description`,把 `type`/`args`/`env` 原地丢掉 ——
 *    于是「厂商在线上告诉我们该怎么登」被裁成一句话,咕咕再去插件里手抄一张登录命令表。
 *    实测(2026-08-27,d15,真起进程)那张手抄表与协议自报的**并不一致**:
 *    claude 的 ACP adapter 自报 `args: ['--cli','auth','login','--claudeai']`(以及第二条
 *    `--console`),而插件里手写的是 `['auth','login']` —— 两条命令、两个程序、两种账号。
 */
export function toAuthMethods(raw: unknown): HarnessAuthMethod[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m: unknown): m is Record<string, unknown> => !!m && typeof m === 'object')
    .map((m) => {
      const id = typeof m.id === 'string' ? m.id : '';
      return {
        id,
        name: typeof m.name === 'string' ? m.name : id,
        ...(typeof m.description === 'string' ? { description: m.description } : {}),
        ...resolveTerminalAuth(m),
        ...(Array.isArray(m.vars) ? { vars: toAuthVars(m.vars) } : {}),
        ...(typeof m.link === 'string' ? { link: m.link } : {}),
      } satisfies HarnessAuthMethod;
    })
    .filter((m) => m.id);
}

/**
 * 一条登录方式到底是不是「跑个终端」,以及怎么跑。
 *
 * ⚠️ 同一件事,实测有**三种**编码,只读规范那一种等于对四家视而不见
 * (2026-08-27 取证,每条都附出处):
 *
 *  1. **规范的判别符** —— `type: "terminal"` + 顶层 `args`/`env`。
 *     实测:`@agentclientprotocol/claude-agent-acp` 0.54.1(d15 真起进程差分)。
 *  2. **qwen 方言** —— 顶层无 `type`,信息塞在 `_meta: { type: 'terminal', args: [...] }`。
 *     出处:`QwenLM/qwen-code@fc0e827` `packages/cli/src/acp-integration/authMethods.ts:10-22`,
 *     发行包 `@qwen-code/qwen-code@0.22.2` 字节一致。
 *     成因不是任性:它钉的是 SDK 0.14.1,那一代的 `AuthMethod` 是**扁平**的
 *     (`{_meta?, description?, id, name}`),`type`/`args` 在类型上无处可放。
 *  3. **`terminal-auth` 方言** —— `_meta['terminal-auth']: { command, args, label }`,
 *     给的是**一条完整命令行**而不是要追加的参数。
 *     出处:`@github/copilot` 1.0.80 `app.js` 偏移 5625022。
 *
 * ❌ 不把三种拉平成一个 `args`:1 与 2 是追加、3 是整条替换。拉平就会拼出一条没人说过的命令。
 * ⚠️ `_meta` 规范上写着「Implementations MUST NOT make assumptions about values at these keys」——
 *    所以这里只认**这两种实测见过的具名方言**,形状对不上一律不认,退回 `agent`/`unknown`。
 *    ❌ 别把它扩成「凡是 _meta 里长得像命令的都试试」。
 */
function resolveTerminalAuth(m: Record<string, unknown>): Partial<HarnessAuthMethod> & {
  kind: HarnessAuthMethod['kind'];
} {
  const declared = authMethodKind(m.type);
  // 1. 规范那一种。
  if (declared === 'terminal') {
    return {
      kind: 'terminal',
      terminal: {
        style: 'append',
        args: Array.isArray(m.args) ? m.args.filter((a: unknown): a is string => typeof a === 'string') : [],
        ...(isStringMap(m.env) ? { env: m.env } : {}),
      },
    };
  }

  const meta = m._meta;
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    const bag = meta as Record<string, unknown>;
    // 2. qwen 方言。
    if (bag.type === 'terminal') {
      return {
        kind: 'terminal',
        terminal: {
          style: 'append',
          args: Array.isArray(bag.args)
            ? bag.args.filter((a: unknown): a is string => typeof a === 'string')
            : [],
          ...(isStringMap(bag.env) ? { env: bag.env } : {}),
        },
      };
    }
    // 3. `terminal-auth` 方言 —— 只在 command 真是个字符串时才认。
    const legacy = bag['terminal-auth'];
    if (legacy && typeof legacy === 'object' && !Array.isArray(legacy)) {
      const entry = legacy as Record<string, unknown>;
      if (typeof entry.command === 'string' && entry.command.trim()) {
        return {
          kind: 'terminal',
          terminal: {
            style: 'command',
            command: entry.command,
            args: Array.isArray(entry.args)
              ? entry.args.filter((a: unknown): a is string => typeof a === 'string')
              : [],
          },
        };
      }
    }
  }

  return { kind: declared };
}

/**
 * 判别符归一。**缺省即 `agent`** —— schema 原文「When no `type` is present, the method is
 * treated as `agent`」(实测:codex-acp 1.3.0 的两条就都不带 `type`)。
 *
 * ❌ 认识不了的值不许当 `agent`:规范允许自定义类型(v2 文档写的是以 `_` 开头),
 *    把它当 agent 就会对着一个没读懂的方法发一个可能被协议禁止的请求。记 `unknown`,
 *    界面照旧说得出它的名字,但不给动作。
 */
function authMethodKind(raw: unknown): HarnessAuthMethod['kind'] {
  if (raw === undefined || raw === null) return 'agent';
  if (raw === 'agent' || raw === 'terminal' || raw === 'env_var') return raw;
  return 'unknown';
}

function isStringMap(value: unknown): value is Record<string, string> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value as Record<string, unknown>).every((v) => typeof v === 'string')
  );
}

function toAuthVars(raw: unknown[]): NonNullable<HarnessAuthMethod['vars']> {
  return raw
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .filter((v) => typeof v.name === 'string')
    .map((v) => ({
      name: v.name as string,
      ...(typeof v.label === 'string' ? { label: v.label } : {}),
      ...(typeof v.secret === 'boolean' ? { secret: v.secret } : {}),
      ...(typeof v.optional === 'boolean' ? { optional: v.optional } : {}),
    }));
}

/** JSON-RPC 错误。带着 `data.authMethods` —— 未登录时协议就是从这里把登录方式交回来的。 */
export class AcpRpcError extends Error {
  constructor(private readonly payload: unknown) {
    // 原因走 `errorDetail`(与运行时回合失败那一行同一份,同一道去敏):ACP 的 Python SDK 把处理函数里
    // 没接住的异常一律包成 `-32603 Internal error`,真正那句话在 `data.details` 里。只取 `message`
    // 时,没配 provider 的 hermes 在界面上只剩一句「Internal error」,而它其实说了该运行 `hermes model`。
    super(redactSecrets(errorDetail(payload) ?? JSON.stringify(payload)));
    this.name = 'AcpRpcError';
  }

  /** 这个错误是不是「要先登录」；是就返回可用的登录方式，不是则 null。 */
  authMethods(): HarnessAuthMethod[] | null {
    const data = (this.payload as { data?: { authMethods?: unknown } })?.data;
    const raw = Array.isArray(data?.authMethods) ? data.authMethods : null;
    // ❌ 不按错误文案匹配 —— 与上面「没装按 errno 判」同一条规矩，这里之前自己破了例：
    // `/auth|login|.../i` 会把 `Unauthorized`、`authentication service unreachable`、任何含
    // `author…` 的 5xx 都读成「要先登录」，然后给出一个空的登录方式列表 —— 界面连"去哪登"
    // 都说不出，用户照着做也修不好。没有结构化字段就当「读不出来」，如实说原因。
    if (!raw) return null;
    return toAuthMethods(raw);
  }

  /**
   * 错误码是不是 ACP 的 `-32000`(要先登录)。
   *
   * 这一条与上面那条是**并列**的两个结构化判据,不是替代:qwen 把登录方式塞在 `data.authMethods`
   * 里,kimi 只回一个裸的 `-32000`。少了这一条,kimi 会被判成「读取失败」——
   * 界面告诉用户「坏了」,而真相是「去登录就行」。
   *
   * ⚠️ 仍然**不是**文案匹配:码表是协议自己的常量(见 ACP_AUTH_REQUIRED_CODE 抬头)。
   */
  isAuthRequiredCode(): boolean {
    return this.code() === ACP_AUTH_REQUIRED_CODE;
  }

  codexStartupReason(): CodexStartupKind { return codexStartupKind(this.payload, true) ?? 'unknown'; }

  /** 对方回的 JSON-RPC 错误码;没有就 undefined。分类判错时这是**第一个**要看的数。 */
  code(): number | undefined {
    const code = (this.payload as { code?: unknown })?.code;
    return typeof code === 'number' ? code : undefined;
  }
}
