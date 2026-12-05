// #6264 在别的机器上建会话 / 起会话失败时给人看的那一句,以及会话打开后转录末尾那一行。
//
// 机器报的是原因码(`remoteFailureKind` 归类);这里按界面语言说「哪台机器、出了什么事、接下来做什么」。
// 原文 ❌ 进这里的任何一句 —— 它在那台机器的日志里、这台桌面的日志里,转录那一行的悬停里只放原因码。
// 纯函数(翻译函数注入),每条判据都有单测。

/** 出错对象上的业务码(SessionpageRpcError 在 gugu 侧 bundle,按形状读);没有 = 传输层失败。 */
export function remoteErrorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code ? code : null;
}
