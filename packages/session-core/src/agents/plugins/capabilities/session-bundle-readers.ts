import { resolveUnitDelivery, type HarnessSessionSurface } from './session-bundle-delivery';
import type { SessionRuntimeCompatibility } from './session-bundle-runtime-compat';
import { declaresSessionTuiLeg } from './session-bundle-sessionpage';
import type { SessionCredentialLifecycle } from './session-bundle-credential';
import type { SessionBundleDescriptor } from './session-bundle-descriptor';

/**
 * 这一家这条腿收不收咕咕经能力包送的 MCP、收哪几种传输(资源库 → MCP 勾选与送达都按它算)。
 * 没有 descriptor、没声明这条腿、或者 `units.mcp` 在这条腿上不是 native = 收不到。
 */
export function sessionMcpDeliveryOn(
  descriptor: Pick<SessionBundleDescriptor, 'surfaces' | 'units' | 'sessionpage'> | undefined,
  leg: 'acp' | 'tui'
): { channel: false } | { channel: true; transports: readonly ('stdio' | 'http')[] } {
  if (!descriptor) return { channel: false };
  // app-server 那类家(codex)的终端腿挂在 `app-server` 这个 surface 上(`declaresSessionTuiLeg`)。
  const surface: HarnessSessionSurface =
    leg === 'tui' && !descriptor.surfaces.includes('tui') && declaresSessionTuiLeg(descriptor) ? 'app-server' : leg;
  if (!descriptor.surfaces.includes(surface as never)) return { channel: false };
  const delivery = resolveUnitDelivery(descriptor.units.mcp, surface);
  if (delivery.kind !== 'native') return { channel: false };
  return { channel: true, transports: delivery.transports ?? ['stdio', 'http'] };
}

/**
 * 这条腿上的会话提示块是不是**每次起进程都要重新投递**。
 *
 * 别的通道把提示块在新建时交出去、之后随引擎自己的会话记录走,续跑时再递一遍就是重复;
 * `'hook-ephemeral'` 每次调用现插、从不进历史 —— 续跑时不递,身份就没了。
 * 宿主据此决定续跑时带不带身份块,❌ 别在调用点按 provider 名字分支。
 */
export function promptBlocksReplayedEverySpawn(
  descriptor: Pick<SessionBundleDescriptor, 'surfaces' | 'units'>,
  surface: HarnessSessionSurface
): boolean {
  if (!descriptor.surfaces.includes(surface as never)) return false;
  const delivery = resolveUnitDelivery(descriptor.units.promptBlocks, surface);
  return delivery.kind === 'native' && delivery.channel === 'hook-ephemeral';
}

/** Resolve the static credential lifecycle declaration for one provider surface. */
export function resolveSessionCredentialLifecycle(
  descriptor: SessionBundleDescriptor,
  surface: HarnessSessionSurface,
): SessionCredentialLifecycle | null {
  return descriptor.credentialLifecycle?.[surface] ?? null;
}

/** 宿主启动这一家时要带上的关自更新 env / argv —— 宿主侧的唯一读法。 */
export function harnessSelfUpdateLaunch(
  descriptor: Pick<SessionBundleDescriptor, 'selfUpdate'>
): { env: Readonly<Record<string, string>>; args: readonly string[] } {
  const control = descriptor.selfUpdate;
  if (control?.kind === 'session-env') return { env: control.env, args: [] };
  if (control?.kind === 'session-argv') return { env: {}, args: control.args };
  return { env: {}, args: [] };
}

/** Env Gugu pins for every process of this harness; it beats the user's own values (see `composeAgentSpawnEnv`). */
export function harnessPinnedEnv(
  descriptor: Pick<SessionBundleDescriptor, 'selfUpdate' | 'vendorDataOff'>
): Readonly<Record<string, string>> {
  return { ...harnessSelfUpdateLaunch(descriptor).env, ...descriptor.vendorDataOff?.env };
}

/**
 * opencode event-module acp 的已知下界。
 *
 * 取 `1.18.0` —— 这条集成是在 opencode `1.18.x` 上做出来的，minor 边界是 semver 里唯一带
 * 含义的分界；`1.17.x` 属于另一个 minor，接口差异没证据可依。
 *
 * ⚠️ ❌ 别把下界抬到「我们碰巧测过的那一版」：那正是这条闸上一版的死法 —— 它钉死
 * `1.18.18`，理由只是当时那台机器装的是它，结果装 `1.18.16` 的人和升到 `1.18.19` 的人**一起**
 * 被拒，composer 里连模型清单都读不出来。上游两三天发一个 patch，这种下界每发一次版就作废一次。
 * 上移它的唯一判据是「某个版本实测坏了」，不是「我们换了台机器测」。
 */
const SUPPORTED_EVENT_MODULE_SESSION_ACP_RUNTIME: Extract<SessionRuntimeCompatibility, { kind: 'semver-supported-floor' }> = {
  kind: 'semver-supported-floor',
  supportedFloor: '1.18.0',
  versionArgs: ['--version'],
};

/** Return the supported runtime floor required by this structural adapter shape. */
export function requiredExactRuntimeCompatibility(
  descriptor: SessionBundleDescriptor,
  surface: HarnessSessionSurface,
): Extract<SessionRuntimeCompatibility, { kind: 'semver-supported-floor' }> | null {
  return surface === 'acp'
    && descriptor.extension.kind === 'event-module'
    && descriptor.extension.format === 'opencode'
    ? SUPPORTED_EVENT_MODULE_SESSION_ACP_RUNTIME
    : null;
}
