// #6264 经 SSH 直连那台机器(端口转发)断开 / 连不上的原因代号(主进程 → 渲染层)。
//
// 主进程(electron/session/main/core/pty/direct-terminal)管连接,但它没有界面语言;
// 它只报「此刻在哪一步 + 原因代号」,由渲染层按界面语言写成人话 ——
// ❌ 主进程自己拼中文句子(那样换了界面语言也还是中文)。
//
// 宿主(electron/server/ssh-machines.ts)给会话页引擎的「怎么连」也放在这里:宿主实现,引擎调用。

import type { DirectTerminalAskpass } from './ssh-prompt';

/** 这一次断开 / 连不上是因为什么。 */
export type DirectTerminalReason =
  /** 网断了 / 连接被重置(睡眠、换 Wi-Fi) */
  | 'network'
  | 'timeout'
  | 'unreachable'
  | 'host-unresolved'
  /** 那台机器拒绝了 SSH(多半在重启) */
  | 'refused'
  | 'auth'
  | 'host-key-rejected'
  | 'host-key-changed'
  /** 人在咕咕里取消了 ssh 的提问(密码 / 口令 / 指纹) */
  | 'cancelled'
  /** ssh 的提问一直没人回答,那台机器等不及断开了 */
  | 'prompt-unanswered'
  /** 那头正常断开(例如 server 升级后重启) */
  | 'ended'
  | 'unknown';

/** 宿主给的「怎么连」:命令本身,以及连不上/断开时怎么认出原因。 */
export type DirectTerminalCommand = {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** 给人看的那台机器(SSH 地址)。 */
  label: string;
  classifyExit(info: { exitCode: number | null; signal: number | string | null; tail: string }): {
    reason: DirectTerminalReason;
    retryable: boolean;
    /** reason = host-key-changed 时:哪台机器、它现在的指纹(界面据此给出删旧记录的命令)。 */
    hostKeyChanged?: { host: string; fingerprint: string | null };
  };
  /** ssh 问人的通道(宿主给;没有 = ssh 照旧自己在终端里问)。会话结束时由会话关掉。 */
  askpass?: DirectTerminalAskpass;
};

/** 经 SSH 直连那台机器去干什么:把这台电脑的 localPort 转到那台机器的 remotePort(工作区的「浏览器」打开 localhost 时)。 */
type DirectSshPurpose = { kind: 'forward'; localPort: number; remotePort: number };

export type DirectTerminalTarget = { deviceId: string; sessionId: string; purpose?: DirectSshPurpose };

/**
 * #6264 端口转发骑在这台机器那条共享连接上时的三条 ssh:确保连接在(要密码就经 askpass 问一次)、
 * 加这条转发(`-O forward`)、撤掉它(`-O cancel`)。没有复用连接(Windows)时不给,转发单开一条连接。
 */
export type SshMuxForward = { ensureArgs: string[]; forwardArgs: string[]; cancelArgs: string[] };

/** 宿主给的:这台机器可以直连就给出连法,否则 null。 */
export type DirectTerminalResolver = (
  target: DirectTerminalTarget
) => Promise<(Omit<DirectTerminalCommand, 'cwd' | 'env'> & { mux?: SshMuxForward }) | null>;
