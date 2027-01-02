import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { GuguMcpRequestTracker } from '../gugu-mcp-host'
import type { ComputerSession } from '../sessionpage/computer-commands'
import { registerGuguTool } from './register-gugu-tool.mjs'

const schema = z.object({
  code: z.string().min(1).max(100_000).describe('JavaScript, with await at the top level and no `return`: the last expression is the result. cua and nodeRepl are there.'),
  title: z.string().max(120).optional().describe('What this does, in a few words, for the person watching.'),
  timeout_ms: z.number().int().min(1_000).max(120_000).optional().describe('Default 30000.'),
}).strict()

/** `js` and `js_reset`: one way to work web pages, Apps and this computer's software. */
export function registerGuguComputerTools(server: McpServer, session: () => Promise<ComputerSession>, track: GuguMcpRequestTracker): void {
  registerGuguTool(server, {
    name: 'js',
    description: 'For Browser Use (web pages and Gugu Apps) or Computer Use (desktop apps), start with `await cua.getState()`. Native desktop apps are read-only. Use browser and Gugu App tabs for page actions. JavaScript variables persist.',
    schema,
    keywords: 'cua browser use computer use 浏览器 网页 电脑控制 操作电脑 桌面应用 截图 点击 鼠标 键盘',
  }, async (raw, signal) => {
    const { code, timeout_ms } = raw as z.infer<typeof schema>
    const { output, error } = await (await session()).run(code, timeout_ms ?? 30_000, signal)
    const content = output.map(part => 'image' in part
      ? { type: 'image' as const, data: part.image, mimeType: part.image.startsWith('/9j/') ? 'image/jpeg' : 'image/png' }
      : { type: 'text' as const, text: part.text })
    if (error !== undefined) content.push({ type: 'text', text: error })
    return { content: content.length ? content : [{ type: 'text' as const, text: 'Done.' }], ...(error !== undefined ? { isError: true } : {}) }
  }, track)
  registerGuguTool(server, {
    name: 'js_reset',
    description: 'Start js afresh: its variables are cleared and the pages it held are given back, still open.',
    schema: z.object({}).strict(),
  }, async () => {
    await (await session()).reset()
    return { content: [{ type: 'text' as const, text: 'Reset.' }] }
  }, track)
}
