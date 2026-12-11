import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { HTML_RENDER_PREVIEW_WIDTH, HTML_RENDER_MAX_BYTES, HTML_RENDER_MAX_HEIGHT, HTML_RENDER_MIN_HEIGHT } from '@gugu/session-chat-ui/html-render'
import type { GuguMcpRequestTracker } from '../gugu-mcp-host'
import { registerGuguTool } from './register-gugu-tool.mjs'


export interface HtmlPreviewRequest { html: string; width: number; appearance: 'light' | 'dark' }
export interface HtmlPreviewResult {
  width: number
  /** The page's own height at the preview width, before applying the frame bounds. */
  contentHeight: number
  height: number
  consoleMessages: { level: string; text: string }[]
  picture: { mimeType: string; data: string }
}
export interface CardPreviewRequest {
  card: { app: string; view: string; data?: Record<string, unknown> }
  width: number
  appearance: 'light' | 'dark'
}
type HtmlPreview = (request: HtmlPreviewRequest | CardPreviewRequest, signal: AbortSignal) => Promise<HtmlPreviewResult>

const schema = z.object({
  html: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  card: z.object({ app: z.string().min(1), view: z.string().min(1), data: z.record(z.string(), z.unknown()).optional() }).strict().optional(),
  width: z.number().int().min(240).max(1600).optional(),
  appearance: z.enum(['light', 'dark']).optional(),
}).strict()

async function pageSource(args: z.infer<typeof schema>): Promise<string> {
  if ((args.html === undefined) === (args.path === undefined)) throw new Error('html_preview takes html or path, one of them')
  if (args.html !== undefined) return args.html
  const file = args.path!
  if (!path.isAbsolute(file) || !/\.html?$/i.test(file)) throw new Error('html_preview path must be an absolute .html file path')
  return readFile(file, 'utf8')
}

/**
 * `html_preview` draws a page for visual and console inspection at the requested viewport.
 * The message measures its own height at the reader's width.
 */
export function registerGuguHtmlPreviewTool(server: McpServer, preview: HtmlPreview, track: GuguMcpRequestTracker): void {
  registerGuguTool(server, {
    name: 'html_preview',
    description: `Preview an html-render page at a sample viewport. Returns a picture, its height at that width, and console output. Send a plain html-render fence; chat sizes it at the reader's width. Provide html or an absolute .html path, at most ${HTML_RENDER_MAX_BYTES / 1024} KB; example width default ${HTML_RENDER_PREVIEW_WIDTH}; appearance light or dark. Or provide card {app, view, data} to paint an App card without interacting or writing.`,
    schema,
  }, async (raw, signal) => {
    const args = raw as z.infer<typeof schema>
    if (args.card) {
      if (args.html !== undefined || args.path !== undefined) throw new Error('html_preview takes either HTML or a card')
      if (Buffer.byteLength(JSON.stringify(args.card.data ?? {})) > 4096) throw new Error('html_preview card data exceeds 4096 bytes')
      const { picture, ...result } = await preview({ card: args.card, width: args.width ?? 420, appearance: args.appearance ?? 'light' }, signal)
      return { content: [
        { type: 'image' as const, ...picture },
        { type: 'text' as const, text: JSON.stringify(result) },
      ] }
    }
    const html = await pageSource(args)
    if (Buffer.byteLength(html) > HTML_RENDER_MAX_BYTES) throw new Error(`html_preview: the page is over ${HTML_RENDER_MAX_BYTES / 1024} KB, which a chat shows as code`)
    const result = await preview({ html, width: args.width ?? HTML_RENDER_PREVIEW_WIDTH, appearance: args.appearance ?? 'light' }, signal)
    const clamped = result.contentHeight > HTML_RENDER_MAX_HEIGHT || result.contentHeight < HTML_RENDER_MIN_HEIGHT
      ? ` The page is ${result.contentHeight} px; a chat frame is ${HTML_RENDER_MIN_HEIGHT}–${HTML_RENDER_MAX_HEIGHT} px.`
      : ''
    const text = JSON.stringify({ width: result.width, height: result.height, contentHeight: result.contentHeight, consoleMessages: result.consoleMessages })
    return {
      content: [
        { type: 'image' as const, data: result.picture.data, mimeType: result.picture.mimeType },
        { type: 'text' as const, text: `${text}\nSend a plain html-render fence. Chat measures its height.${clamped}` },
      ],
    }
  }, track)
}
