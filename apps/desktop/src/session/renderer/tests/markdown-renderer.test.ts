import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '@renderer/lib/ui/markdown-renderer';

vi.mock('@renderer/lib/hooks/useTheme', () => ({
  useTheme: () => ({ effectiveTheme: 'emlight' }),
}));

vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionView: vi.fn(),
}));

vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: {
    navigation: {
      currentViewId: 'home',
      viewParamsStore: {},
    },
  },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }));

const images = vi.hoisted(() => ({ readImage: vi.fn() }));
vi.mock('@renderer/features/sessions/workspace-backend/workspace-backend', () => ({
  workspaceRpc: () => ({ files: { readImage: images.readImage } }),
  workspaceEvents: { on: () => () => {} },
}));

vi.mock('@renderer/lib/ipc', () => ({
  events: {
    on: vi.fn(() => () => {}),
  },
  rpc: {
    app: {
      openExternal: vi.fn(),
    },
  },
}));

describe('MarkdownRenderer', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('MouseEvent', dom.window.MouseEvent);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    container = dom.window.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    dom.window.close();
  });

  it('a workspace image read before, its re-read failed: the image stays and the failure is said beside it', async () => {
    const { followRendererSession } = await import('@/lib/replica');
    const { workspaceImage } = await import('@renderer/features/sessions/workspace-backend/workspace-image');
    followRendererSession('SIGNED_IN', 'account-1');
    images.readImage.mockResolvedValue({ success: true, data: { success: true, dataUrl: 'data:image/png;base64,AAAA' } });
    const props = { content: '![Chart](chart.png)', workspaceImages: { projectId: 'p', workspaceId: 'w', pathOf: (src: string) => src } };
    await act(async () => root.render(React.createElement(MarkdownRenderer, props)));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(container.querySelector('[data-refresh-failed]')).toBeNull();
    images.readImage.mockResolvedValue({ success: false, error: 'disk gone' });
    await act(async () => { await workspaceImage.refresh('p', 'w', 'chart.png').catch(() => undefined); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(container.querySelector('[data-refresh-failed]')).not.toBeNull();
  });

  it.each(['comfortable', 'compact'] as const)(
    'selectively ignores only the non-portable display newline warning in %s rendering',
    (density) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const multiline = renderToStaticMarkup(
          React.createElement(MarkdownRenderer, {
            content: ['$$', '\\text{TOPA}=a+b \\\\', '\\text{TOPB}=c+d', '$$'].join('\n'),
            density,
          })
        );
        const multilineWarnings = warn.mock.calls.flat().join('\n');
        expect(multiline).toContain('TOPA');
        expect(multiline).toContain('TOPB');
        expect(multilineWarnings).not.toContain('newLineInDisplayMode');

        warn.mockClear();
        renderToStaticMarkup(
          React.createElement(MarkdownRenderer, {
            content: ['$$', '中文', '$$'].join('\n'),
            density,
          })
        );
        expect(warn.mock.calls.flat().join('\n')).toContain('unicodeTextInMathMode');
      } finally {
        warn.mockRestore();
      }
    }
  );

  it('prevents browser navigation when a link handler claims a relative href', () => {
    const onOpenLink = vi.fn(() => true);

    act(() => {
      root.render(
        React.createElement(MarkdownRenderer, {
          content: '[booking.read](packages/trpc/server/routers/viewer/bookings/get.handler.ts)',
          onOpenLink,
          density: 'comfortable',
        })
      );
    });

    const link = container.querySelector<HTMLAnchorElement>('a[href]');
    expect(link).not.toBeNull();

    const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    act(() => {
      link?.dispatchEvent(event);
    });

    expect(onOpenLink).toHaveBeenCalledWith(
      'packages/trpc/server/routers/viewer/bookings/get.handler.ts'
    );
    expect(event.defaultPrevented).toBe(true);
  });
});

/**
 * 会话页 markdown 的接线:相对路径链接照旧可点(会话页 agent 输出几乎全是相对路径链接),净化照旧剥脚本,
 * frontmatter 走产品已有的代码块。
 */
describe('MarkdownRenderer · 接线', () => {
  it('相对路径链接仍是可点的 <a>,不是 [blocked] 文本', () => {
    const html = renderToStaticMarkup(
      React.createElement(MarkdownRenderer, {
        content: '[booking.read](packages/trpc/get.handler.ts)',
        density: 'comfortable',
      })
    );
    expect(html).toContain('href="packages/trpc/get.handler.ts"');
    expect(html).not.toContain('[blocked]');
    expect(html).not.toContain('Blocked URL');
  });

  it('净化照旧 —— script 与 javascript: 被剥', () => {
    const html = renderToStaticMarkup(
      React.createElement(MarkdownRenderer, {
        content: '<script>alert(1)</script>正常文字\n\n[点我](javascript:alert(1))',
        density: 'comfortable',
      })
    );
    expect(html).toContain('正常文字');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('javascript:');
  });

  it('文件头的 frontmatter 渲成 yaml 代码块 —— ❌ 不是一个比正文标题还大的 h2', () => {
    const html = renderToStaticMarkup(
      React.createElement(MarkdownRenderer, {
        content: [
          '---',
          'name: session-start-never-blocks-on-cloud',
          'metadata:',
          '  pinned: true',
          '---',
          '',
          '# 会话启动不许等云端',
          '',
          '正文第一段。',
        ].join('\n'),
        density: 'comfortable',
        frontmatter: true,
      })
    );

    expect(html).toContain('data-md="code-block"');
    expect(html).toContain('session-start-never-blocks-on-cloud');
    // ⚠️ 判据取的是 bug 的真实形状,不是「有没有代码块」:不接 remark-frontmatter 时,
    // CommonMark 把首行 `---` 读成分隔线、把收尾的 `---` 读成 setext 下划线,于是整段
    // YAML 变成 <h2> 且前面多一条 <hr>。正文的 # 标题在两种情况下都还是 h1,
    // 所以只查「有 h1」「有 code」会照样绿。
    expect(html).not.toContain('<h2');
    expect(html).not.toContain('<hr');
    expect(html).toContain('会话启动不许等云端');
  });

  it('frontmatter 与同内容的 ```yaml 围栏块渲染结果逐字节一致', () => {
    const render = (content: string) =>
      renderToStaticMarkup(
        React.createElement(MarkdownRenderer, { content, density: 'comfortable', frontmatter: true })
      );

    // 这条比「有没有 code-block」硬:它把 frontmatter 钉在**产品已有的那种代码块**上,
    // 将来代码块换皮、换高亮、换控件,两边一起变,判据不会过期;
    // 而任何让 frontmatter 走上另一条渲染路径的改动都会当场红。
    expect(render(['---', 'name: abc', 'pinned: true', '---'].join('\n'))).toBe(
      render(['```yaml', 'name: abc', 'pinned: true', '```'].join('\n'))
    );
  });

  it('没开 frontmatter 的调用方(PR 评论)里,开头的 `---` 仍按 CommonMark 读成分隔线', () => {
    // 评论是自由文本,不是文件。一条以 `---` 开头、正文里又出现 `---` 的评论,
    // 若按 frontmatter 解析会把中间整段吞进代码块 —— 那是把别人的评论渲毁,不是修好。
    const html = renderToStaticMarkup(
      React.createElement(MarkdownRenderer, {
        content: ['---', '**重点**在这里', '---', '', '后面还有正文'].join('\n'),
        density: 'compact',
      })
    );

    expect(html).toContain('<hr');
    expect(html).toContain('<strong>重点</strong>');
    expect(html).toContain('重点');
    expect(html).not.toContain('data-md="code-block"');
  });
});
