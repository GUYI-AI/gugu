// #6264 分机器的模块(资源库、已安排、存储)看的是别的机器,而那台机器此刻给不出东西时,页面上那一句话。
//
// 写给不懂技术的人:哪台机器、出了什么事、接下来会怎样。原因码 ❌ 进句子(老 server 报的 `unknown_method`、
// 超时的错误名都只用来归类)。纯函数(翻译函数注入),每条判据都有单测。
import { TOO_OLD_CODES, cloudWakeFailureText, type Translate } from '@renderer/features/remote-hosts/connection-status';
import type { CloudComputerWakeFailure } from '@/session/shared/remote-hosts';

export type DeviceScopeNoticeKind = 'offline' | 'server-too-old' | 'unreachable' | 'failed' | 'waking';

export type DeviceScopeNotice = {
  kind: DeviceScopeNoticeKind;
  text?: string;
  /** 句子里带不带「再试一次」(离线、太旧重试也没用)。 */
  retry: boolean;
  /** 页面照旧画上次读到的那一份,但动作全灰:那台机器此刻做不了任何事。 */
  readOnly: boolean;
  /**
   * #2301 Q5: the scope heading's connection state already says this (offline / waking without a failure reason), so
   * the page draws no line of its own; whether it is showing the last copy goes into that heading (「只读缓存」).
   */
  inHeading: boolean;
  /** The page still draws the machine's last copy, including failed refreshes behind cached content. */
  cached: boolean;
  device?: { id: string; name: string };
};

function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : null;
}

export function deviceScopeNotice(
  input: {
    remote: { deviceId: string; deviceLabel: string; online: boolean } | null;
    /** 这一页那一问的错误(react-query 的 error)。 */
    error: unknown;
    /** 手上有没有那台机器上一次的读数(有就照旧画,只读)。 */
    hasData: boolean;
    /**
     * #7199 看的是一台没醒着的云电脑(选了它就在叫醒它,见 RemoteHostsStore.cloudScope):说「正在唤醒」或没叫醒的原因,
     * ❌ 说离线。醒着 / 不是云电脑 = 缺席。
     */
    cloud?: { state: 'asleep' | 'waking' | 'wake-failed'; failure: CloudComputerWakeFailure | null } | null;
  },
  translate: Translate
): DeviceScopeNotice | null {
  const { remote } = input;
  if (!remote) return null;
  const device = remote.deviceLabel;
  const identified = { device: { id: remote.deviceId, name: device } };
  if (input.cloud && !remote.online) {
    const text = input.cloud.failure
      ? cloudWakeFailureText(input.cloud.failure, device, translate)
      : translate(input.hasData ? 'deviceScope.wakingCached' : 'deviceScope.wakingEmpty', { device });
    return { kind: 'waking', text, retry: false, readOnly: true, inHeading: !input.cloud.failure, cached: input.hasData };
  }
  if (remote.online === false) {
    return { ...identified, kind: 'offline', retry: true, readOnly: true, inHeading: false, cached: input.hasData };
  }
  if (!input.error) return null;
  const code = errorCode(input.error);
  // 老 server 不认这个动词(`unknown_method`),或不认一套工作台、线根本开不起来(`server_outdated`)。
  if (code && TOO_OLD_CODES.has(code)) {
    return { kind: 'server-too-old', text: translate('deviceScope.serverTooOld', { device }), retry: false, readOnly: true, inHeading: false, cached: false };
  }
  if (input.error instanceof Error && input.error.name === 'DeviceRpcTimeoutError') {
    return { ...identified, kind: 'unreachable', retry: true, readOnly: false, inHeading: false, cached: input.hasData };
  }
  return { ...identified, kind: 'failed', retry: true, readOnly: false, inHeading: false, cached: input.hasData };
}
