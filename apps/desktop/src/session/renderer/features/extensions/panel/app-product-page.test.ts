import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { registerImageViewerHost } from '@/lib/imageViewer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Each render is another host (`remote:<n>`): the page reads its listing and history through that host's API.
const apis = vi.hoisted(() => new Map<string, unknown>());
vi.mock('@renderer/lib/ipc', () => ({ rpc: { extensions: {} }, rpcOn: (id: string) => ({ extensions: apis.get(id) }), events: { on: () => () => {} }, onMachineEvent: () => () => {} }));
let hosts = 0;

const { AppProductPage } = await import('./app-product-page');
// app-state-ref is bound when app-state loads; this import loaded app-state only through modules that read the ref.
await import('@renderer/lib/stores/app-state');

const listingOf = (listing: { about: Record<string, string>; screenshots: string[] } | Error | null) => ({
  marketListing: vi.fn(async () => {
    if (listing instanceof Error) throw listing;
    return listing ? { success: true, data: listing } : { success: false, error: 'no store listing' };
  }),
  marketHistory: vi.fn(async () => ({ success: true, data: [] })),
});
/** What the market says of the version shown: only a market version has a store listing. */
const cloud = (version: string) => ({ version, compat: null, deprecated: null, releaseNotes: '', publishedAt: '2026-10-01T00:00:00Z', bundleBytes: 1, minAppVersion: '0.2.60', source: null, iconUrl: null, newerNeedsApp: null }) as never;
// Keys and their parameters stay readable in the rendered text.
const translate = ((key: string, params?: Record<string, string>) =>
  params ? `${key}(${Object.values(params).join('|')})` : key) as never;

const pomodoro = {
  id: 'pomodoro-log',
  name: 'Pomodoro',
  version: '1.2.0',
  defaultLocale: 'en',
  permissions: { capabilities: ['agents:tools'] },
  contributes: { tabs: [], mcpServers: [{ name: 'pomodoro', command: 'node', args: ['mcp/server.mjs'] }], instructions: 'pomodoro__log(minutes): log a focus block.' },
} as never;

async function render({ api = listingOf(null), ...props }: Record<string, unknown>, act_?: (document: Document) => Promise<void>) {
  const device = `product-${++hosts}`;
  apis.set(device, api);
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>');
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'navigator', 'getComputedStyle'] as const) {
    vi.stubGlobal(key, key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : dom.window[key]);
  }
  const root = createRoot(dom.window.document.getElementById('root') as HTMLDivElement);
  await act(async () => {
    root.render(
      React.createElement(AppProductPage, {
        subject: { manifest: pomodoro, installRef: { extensionId: 'pomodoro-log', version: '1.2.0' }, cloud: cloud('1.2.0') },
        lifecycle: null,
        locale: 'en',
        translate,
        hostKey: `remote:${device}`,
        onBack: () => undefined,
        onLifecycle: () => undefined,
        onInstallVersion: () => undefined,
        ...props,
      } as never)
    );
  });
  // The listing and the history are replicas: their answers land after a task boundary (react-query's notify), ❌ a clock.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const document = dom.window.document;
  const text = document.body.textContent ?? '';
  if (act_) await act_(document);
  const fieldset = document.querySelector('[data-testid="extension-detail-actions"]') as HTMLFieldSetElement;
  const fieldsetDisabled = fieldset.disabled;
  const buttonsDisabled = [...fieldset.querySelectorAll('button')].map((button) => button.matches(':disabled'));
  const back = document.querySelector('[data-testid="app-product-back"]') as HTMLButtonElement;
  const backDisabled = back.matches(':disabled');
  act(() => root.unmount());
  vi.unstubAllGlobals();
  return { text, fieldsetDisabled, buttonsDisabled, backDisabled };
}

describe('App 的产品页 (#7059)', () => {
  it('opens the selected screenshot in the shared image gallery when the picture itself is clicked', async () => {
    const opened = vi.fn();
    const unregister = registerImageViewerHost(opened);
    try {
      const listing = { about: { en: 'Pomodoro logs focus.' }, screenshots: ['https://download.example/first.png', 'https://download.example/second.png'] };
      await render({ subject: { manifest: pomodoro, installed: undefined, installRef: undefined, cloud: cloud('1.2.0') }, api: listingOf(listing) as never }, async (document) => {
        const shots = document.querySelectorAll<HTMLImageElement>('[data-testid="app-product-preview"] img');
        expect(shots).toHaveLength(2);
        expect(document.querySelector('[data-testid="app-product-preview"] figcaption')).toBeNull();
        await act(async () => shots[1].click());
        expect(opened).toHaveBeenCalledExactlyOnceWith({ items: [
          { url: 'https://download.example/first.png', alt: 'extensions.screenshotOf(Pomodoro|1)', thumb: shots[0] },
          { url: 'https://download.example/second.png', alt: 'extensions.screenshotOf(Pomodoro|2)', thumb: shots[1] },
        ], index: 1 });
      });
    } finally { unregister(); }
  });

  it('offers an information control for declared phone Agent capabilities without a fixed warning', async () => {
    await render({ phoneAgentCapabilities: ['agents:tools'] }, async (document) => {
      expect(document.querySelector('[data-testid="app-product-phone-agent-features"]')).toBeNull();
      expect(document.querySelector('button[aria-label="extensions.phoneAgentCapabilitiesLabel"]')).not.toBeNull();
    });
    await render({}, async (document) => {
      expect(document.querySelector('button[aria-label="extensions.phoneAgentCapabilitiesLabel"]')).toBeNull();
    });
  });

  it('does not offer to install a history version unavailable on this device', async () => {
    const installed = vi.fn();
    const entry = { publishedAt: '2026-10-24T00:00:00Z', releaseNotes: 'A release', compat: null, yanked: null };
    const api = { ...listingOf(null), marketHistory: async () => ({ success: true, data: [
      { ...entry, version: '3.0.0', platformRefusal: 'platforms: this App does not support phone' },
      { ...entry, version: '2.0.0' },
    ] }) };
    await render({ api, onInstallVersion: installed }, async (document) => {
      const toggle = document.querySelector('[data-testid="app-product-news"] button[aria-expanded]')!;
      await act(async () => void toggle.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
      const refused = document.querySelector('[data-testid="extension-history-pomodoro-log-3.0.0"] .xp-history-action')!;
      expect(refused.textContent).toBe('extensions.platformVersionUnavailable');
      expect(refused.querySelector('button')).toBeNull();
      const allowed = document.querySelector('[data-testid="extension-history-pomodoro-log-2.0.0"] .xp-history-action button')!;
      await act(async () => void allowed.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
      expect(installed).toHaveBeenCalledWith({ extensionId: 'pomodoro-log', version: '2.0.0' });
    });
  });

  it('shows why a version was withdrawn and expands release notes only for available versions', async () => {
    const entry = { publishedAt: '2026-10-24T00:00:00Z', releaseNotes: '\n## Headline\n\nDetails of this release', compat: null, yanked: null };
    const api = { ...listingOf(null), marketHistory: async () => ({ success: true, data: [
      { ...entry, version: '3.0.0', yanked: { reason: 'Withdrawn release' } },
      { ...entry, version: '2.0.0' },
    ] }) };
    await render({ api }, async (document) => {
      const click = async (element: Element) => {
        await act(async () => void element.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
      };
      await click(document.querySelector('[data-testid="app-product-news"] button[aria-expanded]')!);
      const withdrawn = document.querySelector('[data-testid="extension-history-pomodoro-log-3.0.0"]')!;
      expect(withdrawn.querySelector('.xp-history-note')?.textContent).toBe('extensions.historyYanked(Withdrawn release)');
      expect(withdrawn.querySelector('button')).toBeNull();

      const available = document.querySelector('[data-testid="extension-history-pomodoro-log-2.0.0"]')!;
      const note = available.querySelector('button.xp-history-note')!;
      expect(note.textContent).toBe('Headline');
      expect(note.getAttribute('aria-expanded')).toBe('false');
      await click(note);
      expect(note.getAttribute('aria-expanded')).toBe('true');
      expect(available.querySelector('.xp-history-body')?.textContent).toContain('Details of this release');
    });
  });

  it('history read before, a refresh that fails is said with a retry, the versions read staying', async () => {
    let fail = false;
    const entry = { publishedAt: '2026-10-24T00:00:00Z', releaseNotes: 'A release', compat: null, yanked: null, version: '2.0.0' };
    const api = { ...listingOf(null), marketHistory: vi.fn(async () => (fail ? { success: false, error: 'machine unreachable' } : { success: true, data: [entry] })) };
    const { marketVersionHistory } = await import('../market-replicas');
    const { queryClient } = await import('@/lib/replica');
    const defaults = queryClient.getDefaultOptions();
    // The model reads a transient failure again (3 more tries) before saying it: no wait between tries here.
    queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, retryDelay: 0 } });
    apis.set('product-refresh', api);
    try {
      await render({ api, hostKey: 'remote:product-refresh' }, async (document) => {
        const toggle = document.querySelector('[data-testid="app-product-news"] button[aria-expanded]')!;
        await act(async () => void toggle.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
        const failure = () => document.querySelector('[data-testid="app-product-news"] [role="alert"]');
        expect(failure()).toBeNull();
        fail = true;
        await act(async () => { await marketVersionHistory.refresh('remote:product-refresh', 'pomodoro-log').catch(() => undefined); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        // Said where the history is, with its own 「读取」 again; the versions read before stay drawn.
        expect(failure()).not.toBeNull();
        expect(failure()!.parentElement!.querySelector('button')).not.toBeNull();
        expect(document.querySelector('[data-testid="extension-history-pomodoro-log-2.0.0"]')).not.toBeNull();
      });
    } finally {
      queryClient.setDefaultOptions(defaults);
    }
  });

  it('「给 agent 工具」那句带上要跑的命令,与同意框同一句', async () => {
    expect((await render({})).text).toContain('node mcp/server.mjs');
  });

  it('市场有来源时发布方后面跟「查看源码」,仓、提交和目录只在悬停提示里;没有来源记录的旧版本不写', async () => {
    const source = { repo: 'shuxueshuxue/promo-skills', path: '.', commit: '6f46446' + 'a'.repeat(33) };
    const subject = (cloud: unknown) => ({ subject: { manifest: pomodoro, installRef: { extensionId: 'pomodoro-log', version: '1.2.0' }, cloud } });
    for (const path of ['.', 'app']) {
      const page = await render(subject({ source: { ...source, path } }), async (document) => {
        const button = document.querySelector('.mk-dh-by button')!;
        expect(button.textContent).toBe('extensions.viewSource');
        expect(button.getAttribute('title')).toBe(`shuxueshuxue/promo-skills @ 6f46446${path === '.' ? '' : ': app'}`);
        expect(button.classList.contains('mk-mono')).toBe(false);
      });
      expect(page.text).not.toContain('shuxueshuxue/promo-skills');
    }
    expect((await render(subject({ source: null }))).text).not.toContain('extensions.viewSource');
  });

  it('只说市场上这一版:装着的是别的版本就说一句,页上没有开关和「收回」;去管它走「App 设置」', async () => {
    const onManage = vi.fn();
    const notes = { ...(pomodoro as object), permissions: { capabilities: ['notifications'] }, platforms: ['desktop', 'phone'] };
    const { text } = await render({ subject: { manifest: notes, installRef: { extensionId: 'pomodoro-log', version: '1.2.0' }, cloud: cloud('1.2.0'), installedVersion: '1.0.0' }, onManage }, async (document) => {
      expect(document.querySelector('[role="switch"]')).toBeNull();
      expect(document.querySelector('[data-testid="app-product-installed-version"]')?.textContent).toBe('extensions.installedVersionNote(1.0.0)');
      await act(async () => void document.querySelector('[data-testid="app-product-manage"]')!.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
    });
    expect(onManage).toHaveBeenCalledOnce();
    expect(text).not.toContain('extensions.revoke');
    expect(text).toContain('extensions.platform.desktop and extensions.platform.phone');
    expect(text).toContain('v1.2.0');
    expect((await render({ subject: { manifest: pomodoro, installRef: { extensionId: 'pomodoro-log', version: '1.2.0' }, cloud: cloud('1.2.0'), installedVersion: '1.2.0' } })).text).not.toContain('extensions.installedVersionNote');
  });

  it('市场版本的介绍读不到就照实说', async () => {
    expect((await render({ api: listingOf(null) as never })).text).toContain('extensions.listingUnavailable');
    const outdated = Object.assign(new Error('older gugu'), { code: 'server_outdated' });
    expect((await render({ api: listingOf(outdated) as never })).text).toContain('extensions.listingPeerOutdated');
  });

  it('头上那颗按钮:能打开就写「打开」,按了交给屏幕去开;没有可开的就不画', async () => {
    let opened = 0;
    const clickAction = async (document: Document) => {
      const button = document.querySelector('[data-testid="app-product-action"]') as HTMLButtonElement | null;
      if (button) await act(async () => void button.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
    };
    const shown = await render({ lifecycle: { kind: 'open' }, onLifecycle: () => (opened += 1) }, clickAction);
    expect(shown.text).toContain('extensions.open');
    expect(opened).toBe(1);
    expect((await render({ lifecycle: null })).text).not.toContain('extensions.open');
  });

  it('那台机器离线 / 太旧(#6264):装、卸、收回、装某一版一起灰,「‹ App」照样能回去', async () => {
    const off = await render({ readOnly: true, lifecycle: { kind: 'get' } });
    expect(off.fieldsetDisabled).toBe(true);
    expect(off.buttonsDisabled.length).toBeGreaterThan(0);
    expect(off.buttonsDisabled.every(Boolean)).toBe(true);
    expect(off.backDisabled).toBe(false);
    expect((await render({ readOnly: false })).fieldsetDisabled).toBe(false);
  });

  it('「对 agent 说」:manifest 写了示例就画出来,点一句交给屏幕去新建任务', async () => {
    const asked: string[] = [];
    const withExamples = { ...(pomodoro as object), examples: ['把刚才查到的三个结论记进随手记'] } as never;
    const { text } = await render(
      { subject: { manifest: withExamples, installRef: { extensionId: 'pomodoro-log', version: '1.2.0' }, cloud: cloud('1.2.0') }, onAsk: (line: string) => asked.push(line) },
      async (document) => {
        const ask = document.querySelector('.mk-ask') as HTMLButtonElement;
        await act(async () => void ask.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
      }
    );
    expect(text).toContain('extensions.askAgent');
    expect(asked).toEqual(['把刚才查到的三个结论记进随手记']);
  });

  it('截图是 defaultLocale 那种语言的界面:界面语言是别的就照实说一句,同一种就不说', async () => {
    const listing = { about: { 'zh-CN': '番茄钟。' }, screenshots: ['https://download.example/a.png'] };
    const zh = { ...(pomodoro as object), defaultLocale: 'zh-CN' } as never;
    const subject = { subject: { manifest: zh, installed: undefined, installRef: undefined, cloud: cloud('1.2.0') }, api: listingOf(listing) as never };
    await render({ ...subject, locale: 'en-US' }, async (document) => {
      expect(document.querySelector('[data-testid="app-product-shots-language"]')?.textContent).toBe('extensions.screenshotsIn(Chinese)');
    });
    await render({ ...subject, locale: 'zh-CN' }, async (document) => {
      expect(document.querySelector('[data-testid="app-product-shots-language"]')).toBeNull();
    });
  });

  it('「它带来了什么」原样写出它给每个 agent 的那一行(`<gugu_apps>` 里就是这句)', async () => {
    await render({}, async (document) => {
      expect(document.querySelector('[data-testid="app-product-instructions"]')?.textContent).toContain('pomodoro__log(minutes): log a focus block.');
    });
  });

});

describe('产品页的语言与去重', () => {
  const office = {
    ...(pomodoro as object),
    id: 'office',
    name: 'Gugu Office',
    defaultLocale: 'en',
    localized: { zh: { name: '咕咕办公' } },
    contributes: { tabs: [], skills: 'skills', instructions: 'Read skill office first.' },
  } as never;
  const listing = { about: { en: 'English blurb.', zh: '中文简介。' }, screenshots: ['https://download.example/a.png'] };
  const subject = (manifest: unknown) => ({ subject: { manifest, installed: undefined, installRef: undefined, cloud: cloud('1.2.0') }, api: listingOf(listing) as never });

  it('「关于」是市场上这一版 store/about 里界面语言的那份,页内直接画,❌ 弹框', async () => {
    const { text } = await render(subject(office), async (document) => {
      expect(document.querySelector('[data-testid="app-product-about-text"]')?.textContent).toContain('English blurb.');
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    });
    expect(text).toContain('Gugu Office');
  });

  it('manifest 写了别的语言才有切换;点「中文」名字和关于一起换', async () => {
    let after = '';
    const { text } = await render(subject(office), async (document) => {
      const items = [...document.querySelectorAll('[data-testid="app-product-language"] button')] as HTMLButtonElement[];
      expect(items.map((item) => item.textContent)).toEqual(['English', '中文']);
      await act(async () => void items[1]!.dispatchEvent(new document.defaultView!.MouseEvent('click', { bubbles: true })));
      after = document.body.textContent ?? '';
    });
    expect(text).toContain('English blurb.');
    expect(after).toContain('中文简介。');
    expect(after).toContain('咕咕办公');
    expect(after).not.toContain('English blurb.');
    // 只写了一种语言:没得换,❌ 画一个只有一格的切换。
    let single = 0;
    await render(subject(pomodoro), async (document) => void (single = document.querySelectorAll('[data-testid="app-product-language"]').length));
    expect(single).toBe(0);
  });

  it('同名的几个页签一行;带程序又带技能说明的,说明跟在工具那一行里,❌ 单起一行', async () => {
    const tabs = {
      ...(pomodoro as object),
      contributes: {
        tabs: [
          { name: 'a', title: 'Office', opensFiles: { chat: ['.pptx'] } },
          { name: 'b', title: 'Office' },
        ],
        skills: 'skills',
        mcpServers: [{ name: 'pomodoro', command: 'node', args: ['mcp/server.mjs'] }],
      },
    } as never;
    const { text } = await render(subject(tabs));
    expect(text.split('extensions.addsTabTitle(Office)').length - 1).toBe(1);
    expect(text).toContain('extensions.addsTabOpens(.pptx)');
    expect(text).toContain('extensions.addsTabPlain');
    // 技能说明只出现那一句(从前还单起一行,名目 extensions.addsSkills)。
    expect(text.split('extensions.addsSkills').length - 1).toBe(1);
    expect(text).toContain('extensions.addsSkillsText');
  });

  it('宿主自己画的页(纯工具 App 默认的那一格)不算「装上后多了什么」里的页签', async () => {
    const toolOnly = { ...(pomodoro as object), contributes: { ...(pomodoro as { contributes: object }).contributes, tabs: [{ name: 'settings', title: 'Settings', hostPage: 'settings' }] } } as never;
    const { text } = await render(subject(toolOnly));
    expect(text).not.toContain('extensions.addsTabTitle');
    expect(text).not.toContain('extensions.addsTabPlain');
    expect(text).toContain('extensions.addsTools');
  });
});
