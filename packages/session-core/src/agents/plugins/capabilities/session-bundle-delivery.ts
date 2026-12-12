export type HarnessSessionSurface = 'acp' | 'tui' | 'app-server';

export type Degradation = {
  code: 'unsupported-channel' | 'violates-zero-residue' | 'upstream-broken' | 'unverified';
  reason: string;
};

/** `X`:某一格自己多带的字段(只有 `mcp` 用,见 {@link McpDeliveryExtra})。 */
export type UnitDelivery<C extends string, X extends object = {}> =
  | ({ kind: 'native'; channel: C } & X)
  | { kind: 'none'; degraded: Degradation };

export type McpDeliveryExtra = {
  /**
   * 这条腿收得下哪几种传输。缺席 = stdio 和 http 都收。
   * (antigravity 终端腿:共用的 `mcp_config.json` 里写不了每条会话的 env,只收 http。)
   */
  transports?: readonly ('stdio' | 'http')[];
};

/**
 * 一个能力单元的投递声明。
 *
 * 扁平写法(`{kind:'native'|'none'}`)= **两条腿同一个答案**,绝大多数家都是这样。
 *
 * `{kind:'per-surface'}` 用于**两条腿答案确实不同**的家 —— 不是为了灵活,是因为
 * 两条腿能递进去的东西本来就不一样(终端腿咕咕能定启动参数,协议腿只能用协议给的字段),
 * 而 behavior `agent-config-boundary` 明令 **❌ 不许借另一条腿的通道假装它有**。
 * 没有这一格,一家「PTY 腿真送到了、ACP 腿什么都没送」就只能二选一地撒谎:
 * 报 native 是替 ACP 腿吹牛,报 none 是把 PTY 腿真做到的事抹掉。
 *
 * ⚠️ 读取一律经 {@link resolveUnitDelivery},❌ 别直接读 `.kind`/`.channel` ——
 * `per-surface` 的 `.kind` 既不是 `'native'` 也不是 `'none'`,直接判会把「两条腿都通」
 * 静默读成「没通」。
 *
 * ⚠️ 这一格**只**开给 `units`。`coexistence` 那八条仍是单值 {@link UnitDelivery}:
 * 它们今天确实也有按腿分叉的实情(kimi 的注释里就写着「session-TUI 腿这四条一条都没有」),
 * 但那是**另一笔账**,要单独测量后再开 —— ❌ 别顺手把这一格铺过去,那等于在没有读数的
 * 情况下把八维一起改成可分叉,把「还没量」伪装成「已经分好了」。
 */
export type SurfaceScopedUnitDelivery<C extends string, X extends object = {}> =
  | UnitDelivery<C, X>
  | {
      kind: 'per-surface';
      surfaces: Partial<Record<HarnessSessionSurface, UnitDelivery<C, X>>>;
    };

/**
 * 取这条腿上的实际投递。
 *
 * `per-surface` 里缺了该腿 = 作者漏写(descriptor 的 `surfaces` 已经声明这条腿存在),
 * 按铁律 fail loud 报错,❌ 不落回 `none` —— 那会把一个漏写伪装成一条如实的降级记录。
 */
export function resolveUnitDelivery<C extends string, X extends object = {}>(
  delivery: SurfaceScopedUnitDelivery<C, X>,
  surface: HarnessSessionSurface
): UnitDelivery<C, X> {
  if (delivery.kind !== 'per-surface') return delivery;
  const leaf = delivery.surfaces[surface];
  if (leaf === undefined) {
    throw new Error(
      `per-surface unit delivery is missing surface '${surface}'`
    );
  }
  return leaf;
}

/**
 * 这个单元是不是**每一条声明了的腿上都** native。
 *
 * 给「咕咕集成档」这类**整家**的问题用:一条腿通、另一条腿不通,整家就不算通 ——
 * ❌ 别改成 `some`,那就是让强的那条腿替弱的那条背书,正是 behavior 禁的那件事。
 */
export function unitDeliveryIsNativeEverywhere(delivery?: {
  kind?: string;
  surfaces?: Record<string, { kind?: string }>;
}): boolean {
  if (delivery?.kind === 'native') return true;
  if (delivery?.kind !== 'per-surface') return false;
  const leaves = Object.values(delivery.surfaces ?? {});
  return leaves.length > 0 && leaves.every((leaf) => leaf?.kind === 'native');
}

/**
 * 这一格**至少有一条腿**是 native。
 *
 * 与上面那个的分工要分清,❌ 别混用:
 *  · `…Everywhere` 回答「整家这一维通不通」——用于咕咕集成档那类**对外承诺**的判据;
 *  · `…Anywhere`   回答「这家有没有自己的物化器值得调」——用于**路由**,不是投递声明。
 *
 * ⚠️ 存在这个函数是因为按腿声明落地时踩过一次:`capability-bundle.ts` 的
 *    `declaresProviderMaterializedDelivery` 是扁平读 `kind === 'native'` 的,而 oh-my-pi 把
 *    最后一格扁平 native(mcp)改成按腿之后就**一格都不剩** ⇒ 它的终端腿当场失去物化器、
 *    会话起不来(CI 抓到)。路由判据要问的是「有没有」,不是「每条腿都有」。
 */
export function unitDeliveryIsNativeAnywhere(delivery?: {
  kind?: string;
  surfaces?: Record<string, { kind?: string }>;
}): boolean {
  if (delivery?.kind === 'native') return true;
  if (delivery?.kind !== 'per-surface') return false;
  return Object.values(delivery.surfaces ?? {}).some((leaf) => leaf?.kind === 'native');
}
