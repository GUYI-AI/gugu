/**
 * #6264 经 SSH 直连那台机器(照 VS Code Remote-SSH 的端口转发:不走咕咕云的消息额度)的连法注入口。
 * 「这台机器能不能直连、怎么连」只有宿主知道(SSH 一步装好时记下的本机映射,见
 * electron/server/ssh-machines.ts):宿主经桥注入 resolver。没注入(网页形态的会话页)或那台机器
 * 不是用 SSH 装的 ⇒ null,端口转发就说「这台机器只经咕咕云连着」。
 *
 * 终端与会话本身不走这里:别的机器上的会话与本机同一套 rpc.pty,帧走那台机器的设备连接
 * (远程 SSH 的机器那条连接就是 SSH,见 host-ws/device-session-host.ts)。
 */
import type { DirectTerminalResolver } from '@shared/direct-terminal-link';

export type { DirectTerminalResolver, DirectTerminalTarget, SshMuxForward } from '@shared/direct-terminal-link';

/** 端口转发那边也要问同一个宿主(port-forward.ts)。 */
export function directSshResolver(): DirectTerminalResolver | null {
  return resolver;
}

let resolver: DirectTerminalResolver | null = null;

export function setDirectTerminalResolver(next: DirectTerminalResolver | null): void {
  resolver = next;
}
