/**
 * 关自更新的**会话级**通道。harness 在会话里自己更新,改的是用户自己的全局安装
 * (`~/.qwen/updates`、`~/Library/Caches/copilot/pkg`、npm/brew 全局包……),同机的会话因此跑在不同版本上。
 * 版本只由用户自己的安装或咕咕的托管安装决定。
 *
 * - `session-env`:只在这一次 spawn 的环境里说,进程退出不留一个字节。
 * - `session-argv`:同一档,载体是 argv(没有 env 开关的家,如 codex 的 `-c`)。只对终端腿成立。
 * - `upstream-blocked`:查过厂商文档、源码与二进制,没有会话级通道。
 *   ❌ 不许为了关掉它去写用户 HOME 下的全局配置 —— 那正是本条要消除的问题。
 *
 * `evidence` 必须带可复核坐标(见 `hasCitedEvidence`),写清在哪一版、哪条代码路径上实测过。
 */
/** 会话级通道的种类 —— 自更新与 hooks(#6195)共用同一套词:env、argv,或查过确实没有(上游阻塞)。 */
export type HarnessSessionChannelKind = 'session-env' | 'session-argv' | 'upstream-blocked';

export type HarnessSelfUpdateControl =
  | { kind: 'session-env'; env: Readonly<Record<string, string>>; evidence: string }
  | { kind: 'session-argv'; args: readonly string[]; evidence: string }
  | { kind: 'upstream-blocked'; evidence: string };
