import { LocalExecutionContext } from '@main/core/execution-context/local-execution-context';

/**
 * 本机版本探针共用的执行上下文。探针缓存按执行上下文分格,每次新建一个就永远查不中 ——
 * 于是每条 ACP 会话、每次 `session_list_harnesses` 都要真探一遍(mac1 实测列一次 ~940 ms)。
 * 本机只有一个答案,共用这一个;就地升级由缓存键里的真实路径 + mtime + size(`diskFileStamp`)识别。
 */
export const localLaunchProbeContext = new LocalExecutionContext();
