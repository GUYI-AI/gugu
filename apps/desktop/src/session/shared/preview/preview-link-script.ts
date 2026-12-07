/**
 * 预览里的链接拦截。
 *
 * 预览跑在 `sandbox="allow-scripts"` 的 iframe 里 —— 没有 `allow-popups`,也没有
 * `allow-top-navigation`。所以页面里的 `<a>` 一旦交回浏览器默认导航,要么静默什么都不发生,
 * 要么把整个预览导走(#5814 / #6156)。凡是**要离开这个预览**的链接,都在这里拦下来
 * postMessage 给宿主,由宿主去开:相对链接交给标签页管理器开文件,`http(s)` 交给浏览器面板。
 *
 * 咕咕自己的链接(`gugu-chat://` / `gugu-file://`)和 `file:` 路径同样要离开预览,一样交给宿主;宿主开不了的
 * 要说一声,❌ 静默(#1863)。只有 `javascript:` 留给页面自己。
 *
 * 页内锚点交给浏览器自己的片段导航(`location.replace`,不多一条历史):滚到目标、`:target` 样式、`hashchange`
 * 都是原生的。不交回默认点击:那样多一条历史,srcdoc 的 `#id` 还按宿主页的地址解析、把预览导走;所以地址按
 * `location.href` 拼成绝对的。
 *
 * 链接脚本还顺带接**双指捏合缩放**(#6456):iframe 里的 wheel 只到得了 iframe 自己的文档,宿主
 * 接不到,所以只能在这里接。改的是文档的 CSS `zoom`(按比例重排,和浏览器的 Cmd± 一样),
 * 换算与上下限用 `pinch-zoom.ts` 同一套常量;普通双指滑动不带 ctrlKey,照常滚动。
 */

import { PREVIEW_ANNOTATION_SPACE_RELEASE } from './html-preview-annotation';
import { DOCUMENT_MAX_ZOOM, DOCUMENT_MIN_ZOOM } from './pinch-zoom';

export const PREVIEW_LINK_MESSAGE_TYPE = 'gugu-preview-link';
export const PREVIEW_SCROLL_MESSAGE_TYPE = 'gugu-preview-scroll';
export const PREVIEW_RESTORE_MESSAGE_TYPE = 'gugu-preview-restore-scroll';
export const PREVIEW_RESTORED_MESSAGE_TYPE = 'gugu-preview-restored';
export const PREVIEW_SELECTION_MESSAGE_TYPE = 'gugu-preview-selection';
export const PREVIEW_ZOOM_MESSAGE_TYPE = 'gugu-preview-zoom';
export const PREVIEW_SET_ZOOM_MESSAGE_TYPE = 'gugu-preview-set-zoom';

const PREVIEW_SCROLL_SCRIPT = `
  var scrollPending = false;
  window.addEventListener('scroll', function(){
    if (scrollPending) return;
    scrollPending = true;
    requestAnimationFrame(function(){
      scrollPending = false;
      parent.postMessage({ type: '${PREVIEW_SCROLL_MESSAGE_TYPE}', x: window.scrollX, y: window.scrollY }, '*');
    });
  }, { passive: true });
  window.addEventListener('message', function(e){
    var data = e.data;
    if (e.source !== parent || !data) return;
    if (data.type === '${PREVIEW_SET_ZOOM_MESSAGE_TYPE}' && Number.isFinite(data.zoom)) {
      document.documentElement.style.zoom = String(Math.min(${DOCUMENT_MAX_ZOOM}, Math.max(${DOCUMENT_MIN_ZOOM}, data.zoom)));
      return;
    }
    if (data.type !== '${PREVIEW_RESTORE_MESSAGE_TYPE}') return;
    if (typeof data.anchor === 'string') {
      // A link's #id: the element it names (an id, else a name), the one a fragment navigation finds.
      var target = document.getElementById(data.anchor) || document.getElementsByName(data.anchor)[0];
      if (target && target.scrollIntoView) target.scrollIntoView({ block: 'start', behavior: 'instant' });
    } else if (Number.isFinite(data.x) && Number.isFinite(data.y)) {
      window.scrollTo({ left: Math.max(0, data.x), top: Math.max(0, data.y), behavior: 'instant' });
    } else return;
    requestAnimationFrame(function(){
      parent.postMessage({ type: '${PREVIEW_RESTORED_MESSAGE_TYPE}' }, '*');
    });
  });
`;

const PREVIEW_PINCH_ZOOM = `
  document.addEventListener('keyup', function(e){
    if (e.code === 'Space') parent.postMessage({ type: '${PREVIEW_ANNOTATION_SPACE_RELEASE}' }, '*');
  }, true);
  document.addEventListener('wheel', function(e){
    if (!e.ctrlKey) return;
    e.preventDefault();
    parent.postMessage({ type: '${PREVIEW_ZOOM_MESSAGE_TYPE}', deltaY: e.deltaY }, '*');
  }, { passive: false, capture: true });
  document.addEventListener('keydown', function(e){
    if (e.isComposing || !(e.metaKey || e.ctrlKey) || e.altKey) return;
    var command = e.key === '0' ? 'resetZoom' : (e.key === '+' || e.key === '=') ? 'zoomIn' : e.key === '-' ? 'zoomOut' : null;
    if (!command) return;
    e.preventDefault();
    e.stopPropagation();
    parent.postMessage({ type: '${PREVIEW_ZOOM_MESSAGE_TYPE}', command: command }, '*');
  }, true);
`;

const PREVIEW_SELECTION_SCRIPT = `
  document.addEventListener('selectionchange', function(){
    var selection = window.getSelection();
    var text = selection && !selection.isCollapsed && selection.rangeCount ? selection.toString() : '';
    var rect = text && text.length <= 16384 ? selection.getRangeAt(0).getBoundingClientRect() : null;
    parent.postMessage({ type: '${PREVIEW_SELECTION_MESSAGE_TYPE}', text: rect ? text : '', rect: rect && rect.toJSON() }, '*');
  });
`;

const PREVIEW_LINK_SCRIPT = `
(function(){${PREVIEW_PINCH_ZOOM}${PREVIEW_SCROLL_SCRIPT}${PREVIEW_SELECTION_SCRIPT}
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href) return;
    if (href.charAt(0) === '#') {
      e.preventDefault();
      location.replace(location.href.split('#')[0] + href);
      return;
    }
    if (/^\\s*javascript:/i.test(href)) return;
    e.preventDefault();
    try { parent.postMessage({ type: ${JSON.stringify(PREVIEW_LINK_MESSAGE_TYPE)}, href: href }, '*'); } catch(_){}
  }, true);
  // 表单提交同理会把预览导走,一律拦下。
  document.addEventListener('submit', function(e){ e.preventDefault(); }, true);
})();
`;

/**
 * 判断一个 href 该不该交给浏览器面板。
 * 协议相对地址(`//example.com/x`)按 https 处理;其余返回 null,由调用方当本机路径解析。
 */
export function toExternalUrl(href: string): string | null {
  if (href.startsWith('//')) return `https:${href}`;
  return /^https?:\/\//i.test(href) ? href : null;
}

/**
 * 壳 DOM 里的文档预览(docx)的链接策略。
 *
 * HTML 预览跑在沙箱 iframe 里(本文件上半):`javascript:` 只在那个无源文档里执行,碰不到宿主。docx 这类
 * 预览没有那层边界 —— 渲染库把文档里的 `<a href>` 直接写进真实渲染窗口的壳 DOM,`javascript:` 一点就在壳里
 * 跑、够得着 `window.electronAPI`(#2452)。所以壳 DOM 的预览统一走这套策略,和 HTML 预览共用 `openHtmlLink`:
 *  - 渲染之后 `stripUnsafeDocumentLinks` 把 http(s)/mailto 以外的 href 去掉(空 href 一起去,否则一点就重载整扇窗);
 *    `#` 文档内书签留着,走原生片段导航(无害);
 *  - 点击交给 `routeDocumentLinkClick`,拦下默认导航,把地址交回宿主由 `openHtmlLink` 开。
 */
const SHELL_DOCUMENT_LINK_SCHEME = /^(?:https?:|mailto:)/i;

export function stripUnsafeDocumentLinks(root: HTMLElement): void {
  for (const anchor of root.querySelectorAll('a[href]')) {
    const href = (anchor.getAttribute('href') ?? '').trim();
    if (href.startsWith('#')) continue;
    if (!SHELL_DOCUMENT_LINK_SCHEME.test(href)) anchor.removeAttribute('href');
  }
}

export function routeDocumentLinkClick(event: MouseEvent, open: (href: string) => void): void {
  const anchor = (event.target as HTMLElement | null)?.closest?.('a[href]');
  if (!anchor) return;
  const href = anchor.getAttribute('href') ?? '';
  if (href.startsWith('#')) return;
  event.preventDefault();
  open(href);
}

/** 群正文没有目录授权:只允许内嵌及 HTTPS 资源,不能借本地协议读取宿主文件。 */
const DOCUMENT_PREVIEW_CSP = [
  "default-src data: blob: https: 'unsafe-inline' 'unsafe-eval'",
  "connect-src https: wss:",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/** 正文和同一份链接/捏合脚本。纯正文的策略放在内容前,srcdoc 也有同样的边界。 */
export function previewDocumentHtml(html: string, documentOnly = false): string {
  const policy = documentOnly
    ? '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + DOCUMENT_PREVIEW_CSP + '">'
    : '';
  return policy + html + '\n<script>' + PREVIEW_LINK_SCRIPT + '</script>';
}
