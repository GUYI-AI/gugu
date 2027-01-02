/**
 * The one ```html-render page builder every surface draws with (chat bubbles, the transcript): the agent's page, drawn
 * in place in a sandboxed frame (`sandbox="allow-scripts"`, an opaque origin) that fits its height.
 *
 * Ported from T3 Code `packages/shared/src/htmlRender.ts` (https://github.com/pingdotgg/t3code, MIT):
 *
 * MIT License
 *
 * Copyright (c) 2026 T3 Tools Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Kept: the bootstrap that themes the page before paint and reports its height and link clicks, the base sheet, the
 * height clamp. Changed: the page comes from the fence (srcdoc) instead of a published attachment, and its theme is the
 * same agent-facing tokens a ```svg figure reads (`svgPalette`: --fg, --muted, --c1 … --c6), not T3's palette.
 * Dropped: shortcut and image forwarding, contained scrollIntoView, file-preview scroll.
 */

import { isZoomCommand, ZOOM_KEYS, type ZoomCommand } from '@gugu/session-shared/zoom';

export const HTML_RENDER_LANGUAGE = 'html-render'
/** The example viewport used by html_preview when no width is supplied. */
export const HTML_RENDER_PREVIEW_WIDTH = 300
export const HTML_RENDER_MIN_HEIGHT = 80
export const HTML_RENDER_MAX_HEIGHT = 2000
/** Source bytes past this stay a code block. */
export const HTML_RENDER_MAX_BYTES = 256 * 1024

// Open network, as T3 Code: https scripts, styles, images, fonts and connections load (a chart library, live data);
// the opaque sandbox keeps the page from this window, its storage and cookies. Nothing is posted by form or rebased.
const HTML_RENDER_CSP = "default-src data: blob: https: 'unsafe-inline' 'unsafe-eval'; connect-src https: wss:; form-action 'none'; base-uri 'none'"

const OPEN_LINK_METHOD = 'ui/open-link'
const SIZE_CHANGED_METHOD = 'ui/notifications/size-changed'
const MESSAGE_METHOD = 'ui/message'
/** A longer reply is not sent: a button answers in a few words, not with a document. */
export const HTML_RENDER_REPLY_MAX = 4000
const CONTROL_METHOD = 'gugu/html-render-control'
const GESTURE_METHOD = 'gugu/html-render-gesture'
/** Host to page: how it is looked at while opened large (`view` null: in place). */
export const HTML_RENDER_VIEW_METHOD = 'gugu/html-render-view'

/** What a reader did inside an enlarged page that its view answers: points are the page's, pan distances the screen's. */
export type HtmlRenderGesture =
  | { kind: 'wheel'; deltaY: number; x: number; y: number }
  | { kind: 'pinch'; factor: number; x: number; y: number }
  | { kind: 'pan'; dx: number; dy: number }
  | { kind: 'command'; command: ZoomCommand }

export function readHtmlRenderGesture(data: unknown): HtmlRenderGesture | undefined {
  if (!data || typeof data !== 'object' || !('method' in data) || data.method !== GESTURE_METHOD) return undefined
  const { kind, deltaY, factor, x, y, dx, dy, command } = data as Record<string, unknown>
  const numbers = (...values: unknown[]) => values.every((value) => Number.isFinite(value))
  if (kind === 'wheel' && numbers(deltaY, x, y)) return { kind, deltaY: deltaY as number, x: x as number, y: y as number }
  if (kind === 'pinch' && numbers(factor, x, y) && (factor as number) > 0) return { kind, factor: factor as number, x: x as number, y: y as number }
  if (kind === 'pan' && numbers(dx, dy)) return { kind, dx: dx as number, dy: dy as number }
  if (kind === 'command' && isZoomCommand(command)) return { kind, command }
  return undefined
}

export function readHtmlRenderControl(data: unknown): 'focus' | 'escape' | undefined {
  if (!data || typeof data !== 'object' || !('method' in data) || data.method !== CONTROL_METHOD || !('action' in data)) return undefined
  return data.action === 'focus' || data.action === 'escape' ? data.action : undefined
}

export function clampHtmlRenderHeight(height: number): number {
  return Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(height)))
}

/**
 * A legacy fence's opening height (```html-render height=320). The loaded page reports its size at the reader's width.
 */
export function readHtmlRenderDeclaredHeight(meta: string | null | undefined): number | undefined {
  const declared = /(?:^|\s)height=(\d+)(?:\s|$)/.exec(meta ?? '')?.[1]
  return declared === undefined ? undefined : clampHtmlRenderHeight(Number(declared))
}

/** The box a page opens at before it reports: what it last reported here, else its declared height, else the minimum. */
export function htmlRenderOpeningHeight(reported: number | undefined, declared: number | undefined): number {
  if (reported !== undefined) return clampHtmlRenderHeight(reported)
  return declared ?? HTML_RENDER_MIN_HEIGHT
}

/** How far outside the viewport a page's frame is mounted: it loads just before it scrolls in, and unloads past it. */
export const HTML_RENDER_NEAR_MARGIN = '400px 0px'

/**
 * Keeps the frame on its own page. A sandboxed page can still navigate its own frame, and so swap itself for a remote
 * page; a second load of the same `srcdoc` (or served address) means it did, so the frame is put back on the page.
 * Returns the unhook.
 */
export function keepHtmlRenderPage(frame: HTMLIFrameElement): () => void {
  let loaded: string | null = null
  const onLoad = () => {
    const served = !frame.hasAttribute('srcdoc')
    const page = served ? frame.getAttribute('src') ?? '' : frame.srcdoc
    if (loaded !== page) {
      loaded = page
      return
    }
    loaded = null
    // Setting it again reloads it.
    if (served) frame.src = page
    else frame.srcdoc = page
  }
  frame.addEventListener('load', onLoad)
  return () => frame.removeEventListener('load', onLoad)
}

export function readHtmlRenderContentSize(data: unknown): { width: number; height: number } | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const { jsonrpc, method, params } = data as Record<string, unknown>
  if (jsonrpc !== '2.0' || method !== SIZE_CHANGED_METHOD) return undefined
  if (typeof params !== 'object' || params === null) return undefined
  const { width, height } = params as Record<string, unknown>
  if (typeof width !== 'number' || !Number.isInteger(width) || width <= 0) return undefined
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) return undefined
  return { width, height }
}

/**
 * The http(s) or Gugu (`gugu-chat://`, `gugu-file://`…) link a page in `frame` asks the host to open, read on the host as the message arrives. Honoured only
 * while the reader is acting in that frame: the window holds a live user activation and the frame has focus (a click
 * or key in the frame gives both). The page's own script posting the message unprompted carries no activation, and a
 * click elsewhere in the app leaves the focus outside the frame.
 */
export function readHtmlRenderLinkRequest(data: unknown, frame: HTMLIFrameElement): string | undefined {
  const url = requestFromReader(data, frame, OPEN_LINK_METHOD)?.url
  return typeof url === 'string' && /^(https?|gugu(-[a-z0-9-]+)?):\/\//i.test(url) ? url : undefined
}

/** The words a page sends as the reader (`ui/message`, MCP Apps), under the same condition as a link. */
export function readHtmlRenderReplyRequest(data: unknown, frame: HTMLIFrameElement): string | undefined {
  const params = requestFromReader(data, frame, MESSAGE_METHOD)
  const content = params?.content as { type?: unknown; text?: unknown } | undefined
  if (params?.role !== 'user' || content?.type !== 'text' || typeof content.text !== 'string') return undefined
  const text = content.text.trim()
  return text && text.length <= HTML_RENDER_REPLY_MAX ? text : undefined
}

function requestFromReader(data: unknown, frame: HTMLIFrameElement, wanted: string): Record<string, unknown> | undefined {
  if (!navigator.userActivation.isActive || document.activeElement !== frame) return undefined
  if (typeof data !== 'object' || data === null) return undefined
  const { jsonrpc, method, params } = data as Record<string, unknown>
  if (jsonrpc !== '2.0' || method !== wanted || typeof params !== 'object' || params === null) return undefined
  return params as Record<string, unknown>
}

const BASE_CSS =
  'html{box-sizing:border-box;padding:8px;color:var(--fg);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;overflow-x:auto}' +
  'body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}'

/**
 * What a page takes from the surface its frame sits on (`element`, the frame's parent, as painted now): the host's
 * palette, with `--fg` the surface's own text colour, `--muted`, `--accent`, `--border` and `--surface` mixed from it as
 * the host mixes its own from its text (accent is ink, border and surface faint washes of it; tokens.css). The chart
 * colours `--c1`…`--c6` stay the host's: they read on either fill. An own-message bubble paints its own text (light on a
 * dark fill in a light theme), so a page in it reads as the bubble's words do, as a fill inside that bubble is mixed
 * from its text (messageBubbleStyle.ts). The same live frame keeps that palette when expanded.
 */
export function htmlRenderSurface(element: Element, hostPalette: Record<string, string>): Record<string, string> {
  return htmlRenderPalette(getComputedStyle(element).color, hostPalette)
}

/** The page's palette on a surface whose text is `fg`: the host's, with the text tokens mixed from `fg` (see above). */
export function htmlRenderPalette(fg: string, hostPalette: Record<string, string>): Record<string, string> {
  return {
    ...hostPalette,
    fg,
    muted: `color-mix(in oklab, ${fg} 68%, transparent)`,
    accent: fg,
    border: `color-mix(in oklab, ${fg} 10%, transparent)`,
    surface: `color-mix(in oklab, ${fg} 6%, transparent)`,
  }
}

/**
 * The page's `:root`: the palette as `--token` variables, plus the host's fonts and corner radius, in the light scheme,
 * as its frame element is (HTML_RENDER_FRAME_SCHEME). Only a light page in a light frame keeps the frame's canvas
 * transparent, so the page sits on the message's own fill: a dark page is painted on an opaque dark canvas even in a
 * dark frame, and a page whose scheme differs from its frame's on an opaque one too (Electron 45, mac1 11-26: a dark page
 * on the dark theme's bubble drew a #121212 box). The page's colours come from the tokens, which follow the surface.
 */
export const HTML_RENDER_FRAME_SCHEME = 'light'

export function htmlRenderRootCss(palette: Record<string, string>, fonts: { sans: string; mono: string }): string {
  const declarations = Object.entries(palette).map(([token, value]) => `--${token}:${value.replace(/[;{}<>]/g, '')};`).join('')
  const font = (value: string) => value.replace(/[;{}<>]/g, '')
  return `:root{color-scheme:${HTML_RENDER_FRAME_SCHEME};${declarations}--font-sans:${font(fonts.sans)};--font-mono:${font(fonts.mono)};--radius:0.625rem}`
}

/** The page's own height, as a script expression: what the bootstrap reports, and what html_preview measures. */
export const HTML_RENDER_HEIGHT_EXPRESSION = `(() => {
  const root = document.documentElement;
  const overflowHeight = root.scrollHeight > root.clientHeight ? root.scrollHeight : 0;
  // A viewport-sized body can clip its contents without extending the root's scroll area.
  // Measure only its overflow, not its viewport-sized box, to avoid feeding the frame height back into itself.
  const body = document.body;
  const bodyOverflow = body && body.scrollHeight > body.clientHeight
    ? body.getBoundingClientRect().top + scrollY + body.clientTop + body.scrollHeight + parseFloat(getComputedStyle(root).paddingBottom)
    : 0;
  // The root's scroll area excludes any horizontal scrollbar. Reserve that space as well as the content.
  const scrollbarHeight = Math.max(0, innerHeight - root.clientHeight);
  return Math.ceil(Math.max(root.getBoundingClientRect().height, overflowHeight, bodyOverflow) + scrollbarHeight);
})()`

// A focus inside an opaque iframe does not bubble to the host document. Report the reader entering or tapping the page;
// the host still checks the source window and document.activeElement before retaining a row or closing a popover.
const FRAME_CONTROL_SCRIPT = `var control=function(a){window.parent.postMessage({method:${JSON.stringify(CONTROL_METHOD)},action:a},"*");};
window.addEventListener("focus",function(e){if(e.isTrusted)control("focus");});
window.addEventListener("keydown",function(e){if(e.isTrusted&&e.key==="Escape"&&!e.defaultPrevented)control("escape");});`

// Opened large, the page is zoomed by the host, which hears nothing from inside this frame: report what would zoom or pan
// it. The page's own handlers come first (whatever it prevents is its own), and in place it keeps every gesture.
// Ctrl+wheel (a trackpad pinch) zooms; a plain wheel zooms as over a picture, unless there is something to scroll. A
// mouse drags a zoomed page except from its controls; a touch screen scrolls natively until zoomed and always pinches.
const FRAME_VIEW_SCRIPT = `(function(){var view=null,points=new Map(),dragged=false,root=document.documentElement;
function tell(g){g.method=${JSON.stringify(GESTURE_METHOD)};window.parent.postMessage(g,"*");}
window.addEventListener("message",function(e){if(e.source!==window.parent||!e.data||e.data.method!==${JSON.stringify(HTML_RENDER_VIEW_METHOD)})return;view=e.data.view;var z=view&&view.zoom>1;root.style.touchAction=view?(z?"none":"pan-x pan-y"):"";root.style.userSelect=z?"none":"";root.style.cursor=z?"grab":"";if(!view)points.clear();});
function scrolls(t){for(var n=t;n&&n.nodeType===1&&n!==document.body&&n!==root;n=n.parentElement){var s=getComputedStyle(n);if((n.scrollHeight>n.clientHeight&&/auto|scroll/.test(s.overflowY))||(n.scrollWidth>n.clientWidth&&/auto|scroll/.test(s.overflowX)))return true;}return root.scrollHeight>root.clientHeight||root.scrollWidth>root.clientWidth;}
window.addEventListener("wheel",function(e){if(!view||!e.isTrusted||e.defaultPrevented)return;if(!e.ctrlKey&&!e.metaKey&&(view.long||scrolls(e.target)))return;e.preventDefault();tell({kind:"wheel",deltaY:e.deltaY,x:e.clientX,y:e.clientY});},{passive:false});
window.addEventListener("keydown",function(e){if(!view||!e.isTrusted||e.defaultPrevented||e.isComposing||!(e.ctrlKey||e.metaKey)||e.altKey)return;var keys=${JSON.stringify(ZOOM_KEYS)};var c=Object.keys(keys).find(function(n){return keys[n].indexOf(e.key)!==-1;});if(!c)return;e.preventDefault();tell({kind:"command",command:c});});
function two(){var p=Array.from(points.values());return{d:Math.hypot(p[0].sx-p[1].sx,p[0].sy-p[1].sy),sx:(p[0].sx+p[1].sx)/2,sy:(p[0].sy+p[1].sy)/2,x:(p[0].x+p[1].x)/2,y:(p[0].y+p[1].y)/2};}
function at(e){return{sx:e.screenX,sy:e.screenY,x:e.clientX,y:e.clientY,mouse:e.pointerType==="mouse",moved:false};}
window.addEventListener("pointerdown",function(e){dragged=false;if(!view||!e.isTrusted||e.defaultPrevented)return;if(e.pointerType==="mouse"&&(e.button!==0||view.zoom<=1||e.target.closest&&e.target.closest("a,button,input,select,textarea,label,summary,canvas,[draggable=true],[contenteditable],[role=button],[role=slider]")))return;points.set(e.pointerId,at(e));});
window.addEventListener("pointermove",function(e){var p=points.get(e.pointerId);if(!p)return;if(p.mouse&&!(e.buttons&1)){points.delete(e.pointerId);return;}if(points.size===2){var a=two();points.set(e.pointerId,at(e));var b=two();dragged=true;if(a.d&&b.d)tell({kind:"pinch",factor:b.d/a.d,x:b.x,y:b.y});tell({kind:"pan",dx:b.sx-a.sx,dy:b.sy-a.sy});return;}if(points.size!==1||view.zoom<=1)return;var dx=e.screenX-p.sx,dy=e.screenY-p.sy;if(!p.moved&&Math.hypot(dx,dy)<4)return;if(!p.moved&&p.mouse&&e.target.setPointerCapture)e.target.setPointerCapture(e.pointerId);p.moved=dragged=true;p.sx=e.screenX;p.sy=e.screenY;tell({kind:"pan",dx:dx,dy:dy});});
function lift(e){points.delete(e.pointerId);}window.addEventListener("pointerup",lift);window.addEventListener("pointercancel",lift);
window.addEventListener("click",function(e){if(dragged){dragged=false;e.preventDefault();e.stopImmediatePropagation();}},true);})();`

// Reports the page's height whenever it changes, and hands http(s) and Gugu link clicks to the host (the frame cannot navigate).
// An in-page `#id` is this page's own fragment navigation (`:target`, `hashchange`): a srcdoc page resolves a bare `#id`
// against the host's address, so the default click would load that into the frame instead.
const BOOTSTRAP_SCRIPT = `(function(){if(window.parent===window)return;var n=0,h,w;window.gugu={reply:function(t){window.parent.postMessage({jsonrpc:"2.0",id:"gg-reply-"+(++n),method:${JSON.stringify(MESSAGE_METHOD)},params:{role:"user",content:{type:"text",text:String(t)}}},"*");}};${FRAME_CONTROL_SCRIPT}${FRAME_VIEW_SCRIPT}document.addEventListener("click",function(e){var l=e.isTrusted?e.composedPath().find(function(t){return t&&t.matches&&t.matches("a[href]");}):null,u;if(!l)return;if(l.getAttribute("href").charAt(0)==="#"){e.preventDefault();location.replace(location.href.split("#")[0]+l.getAttribute("href"));return;}try{u=new URL(l.getAttribute("href"),document.baseURI);}catch(x){return;}if(!/^(https?|gugu(-[a-z0-9-]+)?):$/.test(u.protocol))return;e.preventDefault();window.parent.postMessage({jsonrpc:"2.0",id:"gg-link-"+(++n),method:${JSON.stringify(OPEN_LINK_METHOD)},params:{url:u.href}},"*");},true);var z=function(){var v=${HTML_RENDER_HEIGHT_EXPRESSION};if(v===h&&innerWidth===w)return;h=v;w=innerWidth;window.parent.postMessage({jsonrpc:"2.0",method:${JSON.stringify(SIZE_CHANGED_METHOD)},params:{width:w,height:v}},"*");};var o=window.ResizeObserver?new ResizeObserver(z):null;if(o)o.observe(document.documentElement);document.addEventListener("DOMContentLoaded",function(){if(o&&document.body)o.observe(document.body);z();});window.addEventListener("load",z);window.addEventListener("resize",z);})();`

function bootstrapMarkup(scan: string, rootCss: string): string {
  return [
    `<meta http-equiv="Content-Security-Policy" content="${HTML_RENDER_CSP}">`,
    /<meta\s[^<>]*charset/i.test(scan.slice(0, 4096)) ? '' : '<meta charset="utf-8">',
    /<meta\s(?:[^"'<>]|"[^"]*"|'[^']*')*name\s*=\s*["']?viewport/i.test(scan)
      ? ''
      : '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="gg-html-render-theme">${rootCss}${BASE_CSS}</style>`,
    `<script>${BOOTSTRAP_SCRIPT}</script>`,
  ].join('')
}

// Blank inert content without shifting offsets so it cannot receive the bootstrap.
const blankNonMarkup = (html: string) => {
  const scan = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)|<plaintext\b[\s\S]*$/gi,
    (match) => ' '.repeat(match.length),
  )
  const parts: string[] = []
  let depth = 0
  let start = 0
  let at = 0
  for (const match of scan.matchAll(/<(\/?)template(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?\/?>/gi)) {
    if (!match[1]) {
      if (depth++ === 0) start = match.index
    } else if (depth > 0 && --depth === 0) {
      const end = match.index + match[0].length
      parts.push(scan.slice(at, start), ' '.repeat(end - start))
      at = end
    }
  }
  if (depth > 0) {
    parts.push(scan.slice(at, start), ' '.repeat(scan.length - start))
    at = scan.length
  }
  parts.push(scan.slice(at))
  return parts.join('')
}

/** A fence closes when its last line is a run of three or more backticks or tildes (CommonMark); a streaming one has not. */
export function fenceClosed(raw: string): boolean {
  return /\n[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(raw.trimEnd())
}

/** The fence's page with the policy, theme and bootstrap first in its head (a fragment gets a document around it). */
export function htmlRenderDocument(html: string, rootCss: string): string {
  const scan = blankNonMarkup(html)
  const markup = bootstrapMarkup(scan, rootCss)
  const headOpen = /<head(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan)
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length
    return html.slice(0, at) + markup + html.slice(at)
  }
  const htmlOpen = /<html(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan)
  if (htmlOpen) {
    const at = htmlOpen.index + htmlOpen[0].length
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)
  if (doctype) {
    const at = doctype[0].length
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`
  }
  return `<!doctype html><head>${markup}</head>${html}`
}
