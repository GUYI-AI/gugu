/**
 * MCP server 名 → codex 的**配置键**。
 *
 * 这个键不只是配置里的一行字:codex 用它当 server 的**标识**。宿主执行动态工具时要发
 * `mcpServer/tool/call { server: <键> }`,键对不上就是
 * `{"code":-32603,"message":"unknown MCP server '<名>'"}`(2026-08-20 实测原文)。
 *
 * ⚠️ 别拿工具名去推这个键:codex 暴露给模型的工具名是规范化过的,而 server 标识是**原始配置键**。
 * 两者不是一回事 —— 我按工具名反推过一次,得到的正是上面那条 -32603。改名成 `gugu` 后两者恰好
 * 同形(名字里没有需要归一的字符),但那是巧合,❌ 不能当成规则依赖。
 *
 * 薄适配器(`codex-app-server-acp.mjs` 的 `mcpConfig()`)一直用同一个消毒函数,
 * 这里与它对齐,让同一台 server 在两条 transport 上同名。
 */
export function mcpConfigKey(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, '_');
}
