import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/i18n';
import type { RemoteHostDevice } from '@/session/shared/remote-hosts';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { PageHeader } from '@renderer/lib/components/page-header';
import { DeviceScopeProvider } from './device-scope-picker';
import { DeviceScopeStore, LOCAL_DEVICE_SCOPE } from './device-scope-store';
import { MachinePicker } from './machine-picker';
import { menuRowCheckClassName } from '@/components/ui/Menu';
import type { MachineChoice } from './machine-choice';

const mocks = vi.hoisted(() => ({
  read: true,
  hosts: new Map<string, { device: RemoteHostDevice }>(),
  states: new Map<string, string>(),
  signIn: vi.fn(),
}));

vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({
  remoteHostsStore: {
    get hasReadDevices() {
      return mocks.read;
    },
    start: () => () => {},
    get hosts() {
      return mocks.hosts;
    },
    rpc: {},
    device: (id: string) => mocks.hosts.get(id)?.device ?? null,
    connectionState: (id: string) => mocks.states.get(id) ?? 'connected',
    cloudScope: () => null,
    canAddMachine: false,
    openAddMachine: () => {},
    signIn: mocks.signIn,
  },
}));

// 菜单原语在 jsdom 里不弹层:把它摊平成就地渲染的按钮,判据看的是「菜单里画了什么、点了选谁」。
vi.mock('@renderer/lib/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => children,
  DropdownMenuSeparator: () => null,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'menu' }, children),
  DropdownMenuItem: ({
    children,
    disabled,
    onClick,
    ...props
  }: {
    children: React.ReactNode;
    disabled?: boolean;
    onClick?: () => void;
  }) =>
    React.createElement(
      'button',
      { type: 'button', role: 'menuitem', ...props, disabled, onClick: disabled ? undefined : onClick },
      children
    ),
  DropdownMenuTrigger: ({ render }: { render?: React.ReactNode }) => render ?? null,
}));

function host(id: string, over: Partial<RemoteHostDevice> = {}): RemoteHostDevice {
  return {
    id,
    label: id,
    isOnline: true,
    platform: 'linux',
    lastSeenAt: null,
    sessionDigest: null,
    directTerminal: false,
    ...over,
  };
}

/** A module's choice as it starts in a fresh run (the choice is a memory-only view-state entry, shared within one run). */
function freshScope(key: string): DeviceScopeStore {
  const store = new DeviceScopeStore(key);
  store.select(LOCAL_DEVICE_SCOPE);
  return store;
}

describe('机器选择器:一个组件、一个位置(#6264)', () => {
  let dom: JSDOM;
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    mocks.hosts.clear();
    mocks.read = true;
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost' });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('HTMLElement', dom.window.HTMLElement);
    vi.stubGlobal('Element', dom.window.Element);
    vi.stubGlobal('Node', dom.window.Node);
    vi.stubGlobal('Event', dom.window.Event);
    vi.stubGlobal('CustomEvent', dom.window.CustomEvent);
    container = dom.window.document.querySelector('#root') as HTMLDivElement;
    root = createRoot(container);
    setLocalePreference('zh-CN');
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    dom.window.close();
  });

  async function render(...children: React.ReactNode[]) {
    await act(async () => {
      root.render(React.createElement(SessionLocalizationProvider, null, ...children));
    });
  }

  const machines: MachineChoice[] = [
    { id: 'local', label: '本机', isLocal: true, isOnline: true, kind: 'computer', platform: 'darwin' },
    { id: 'd22', label: 'd22', isLocal: false, isOnline: true, kind: 'server', platform: 'linux', link: 'ssh' },
    {
      id: 'linux1',
      label: 'Linux 1',
      isLocal: false,
      isOnline: false,
      kind: 'server',
      platform: 'linux',
      lastSeenAt: '2026-09-24T08:00:00Z',
    },
  ];

  it('页标题尺寸的触发器是 ghost:种类图标、(别的机器)在线点、名字、箭头;系统与连法不进触发器', async () => {
    await render(React.createElement(MachinePicker, { machines, selectedId: 'd22', onSelect: () => {} }));
    const trigger = container.querySelector('[data-testid="machine-picker"]') as HTMLButtonElement;
    expect(trigger.getAttribute('data-size')).toBe('title');
    expect(trigger.querySelector('[data-kind="server"]')).not.toBeNull();
    expect(trigger.querySelector('[data-slot="machine-dot"]')?.getAttribute('data-state')).toBe('live');
    expect(trigger.textContent).toBe('d22');
    // 与 app 其余选择器触发器同一套:没有边框、静息没有底色,只有悬停 / 按下 / 开着三档。
    expect(trigger.className).not.toMatch(/\bborder\b|bg-foreground/);
    expect(trigger.className).toContain('hover:bg-row-hover');
  });

  it('锁定(项目页):只显示所选那台、没有菜单、没有箭头,不是一个点了没反应的按钮', async () => {
    const onSelect = vi.fn();
    await render(
      React.createElement(MachinePicker, {
        machines,
        selectedId: 'd22',
        onSelect,
        size: 'compact',
        lockedHint: '项目固定在这台机器上',
      })
    );
    const chip = container.querySelector('[data-testid="machine-picker"]') as HTMLElement;
    expect(chip.getAttribute('data-locked')).toBe('true');
    expect(chip.getAttribute('data-selected-id')).toBe('d22');
    expect(chip.tagName).not.toBe('BUTTON');
    expect(chip.textContent).toBe('d22');
    expect(chip.querySelector('[data-slot="machine-dot"]')?.getAttribute('data-state')).toBe('live');
    // 没有菜单:别的机器、「添加一台机器」都不出现。
    expect(container.querySelector('[data-device-id]')).toBeNull();
    expect(container.querySelector('[data-testid="menu"]')).toBeNull();
    // 只读项的样子:没有悬停 / 按下那几档。
    expect(chip.className).not.toContain('hover:bg-row-hover');
  });

  it('锁定的离线机器照样写「离线」', async () => {
    await render(
      React.createElement(MachinePicker, { machines, selectedId: 'linux1', onSelect: () => {}, lockedHint: 'x' })
    );
    const chip = container.querySelector('[data-testid="machine-picker"]') as HTMLElement;
    expect(chip.querySelector('[data-slot="machine-offline"]')).not.toBeNull();
  });

  it('本机不画在线点', async () => {
    await render(React.createElement(MachinePicker, { machines, selectedId: 'local', onSelect: () => {} }));
    const trigger = container.querySelector('[data-testid="machine-picker"]') as HTMLButtonElement;
    expect(trigger.querySelector('[data-slot="machine-dot"]')).toBeNull();
    expect(trigger.querySelector('[data-kind="computer"]')).not.toBeNull();
  });

  it('选着一台离线的:点是灰的,名字后面一段淡色「离线」', async () => {
    await render(
      React.createElement(MachinePicker, { machines, selectedId: 'linux1', onSelect: () => {}, offlineSelectable: true })
    );
    const trigger = container.querySelector('[data-testid="machine-picker"]') as HTMLButtonElement;
    expect(trigger.querySelector('[data-slot="machine-dot"]')?.getAttribute('data-state')).toBe('offline');
    expect(trigger.querySelector('[data-slot="machine-offline"]')?.textContent).toBe('离线');
  });

  it('标题里已经说了连接状态(stateInHeading):触发器不再画点和「离线」,菜单里照旧', async () => {
    await render(
      React.createElement(MachinePicker, { machines, selectedId: 'linux1', onSelect: () => {}, offlineSelectable: true, stateInHeading: true })
    );
    const trigger = container.querySelector('[data-testid="machine-picker"]') as HTMLButtonElement;
    expect(trigger.querySelector('[data-slot="machine-dot"]')).toBeNull();
    expect(trigger.querySelector('[data-slot="machine-offline"]')).toBeNull();
    expect(trigger.textContent).toContain('Linux 1');
    const row = container.querySelector('[data-device-id="linux1"]') as HTMLButtonElement;
    expect(row.querySelector('[data-slot="machine-dot"]')?.getAttribute('data-state')).toBe('offline');
    expect(row.textContent).toMatch(/离线（.+）/);
  });

  it('菜单:每行图标、(别的机器)点、名字,右边「系统 · 连法」;选中的那行标出来;离线的淡着(能选与否看页面)', async () => {
    const onSelect = vi.fn();
    await render(React.createElement(MachinePicker, { machines, selectedId: 'd22', onSelect, offlineSelectable: true }));
    const row = (id: string) => container.querySelector(`[data-device-id="${id}"]`) as HTMLButtonElement;
    expect(row('d22').getAttribute('data-selected')).toBe('true');
    expect(row('local').getAttribute('data-selected')).toBe('false');
    expect(row('d22').textContent).toContain('Linux，远程 SSH');
    expect(row('local').textContent).toContain('macOS');
    expect(row('linux1').textContent).toMatch(/离线（.+）/);
    expect(row('linux1').className).toContain('text-foreground-passive');
    // The chosen row is marked by the menu's trailing check, the one every menu uses.
    expect(row('d22').querySelector(`.${menuRowCheckClassName}`)).not.toBeNull();
    expect(row('local').querySelector(`.${menuRowCheckClassName}`)).toBeNull();
    expect(row('local').querySelector('[data-slot="machine-dot"]')).toBeNull();
    expect(row('linux1').disabled).toBe(false);
    await act(async () => row('linux1').click());
    expect(onSelect).toHaveBeenCalledWith('linux1');
  });

  it('新建框不给选离线的(选了也建不了)', async () => {
    const onSelect = vi.fn();
    await render(React.createElement(MachinePicker, { machines, selectedId: 'local', onSelect, size: 'compact' }));
    const offline = container.querySelector('[data-device-id="linux1"]') as HTMLButtonElement;
    expect(offline.disabled).toBe(true);
    expect(container.querySelector('[data-testid="machine-picker"]')?.getAttribute('data-size')).toBe('compact');
  });

  it('新建框里要先登录的远程 SSH 机器能选:选它 = 要用它,当场登录', async () => {
    const onSelect = vi.fn();
    const signInFirst: MachineChoice = { id: 'ssh1', label: 'example-server', isLocal: false, isOnline: false, needsSignIn: true, link: 'ssh' };
    await render(React.createElement(MachinePicker, { machines: [...machines, signInFirst], selectedId: 'local', onSelect, size: 'compact' }));
    const row = container.querySelector('[data-device-id="ssh1"]') as HTMLButtonElement;
    expect(row.disabled).toBe(false);
    expect(row.textContent).toContain('需要登录');
    await act(async () => row.click());
    expect(mocks.signIn).toHaveBeenCalledWith('ssh1');
    expect(onSelect).toHaveBeenCalledWith('ssh1');
  });

  it('模块层挂一份:模块里每一页的标题右边都是同一个选择器、同一份选择', async () => {
    mocks.hosts.set('d22', { device: host('d22', { hostKind: 'server', directTerminal: true }) });
    const library = freshScope('gugu.library.device');
    const automations = freshScope('gugu.automations.device');
    await render(
      React.createElement(
        DeviceScopeProvider,
        {
          store: library,
          children: React.createElement(
            React.Fragment,
            null,
            React.createElement(PageHeader, {
              title: '提示词',
            }),
            React.createElement(PageHeader, {
              title: '智能体',
            })
          ),
        }
      ),
      React.createElement(
        DeviceScopeProvider,
        {
          store: automations,
          children: React.createElement(PageHeader, {
            title: '已安排',
          }),
        }
      )
    );

    const rows = [...container.querySelectorAll('[data-slot="page-title-row"]')];
    expect(rows).toHaveLength(3);
    for (const titleRow of rows) {
      // 标题后面紧跟着选择器,同一行。
      expect(titleRow.children[0]?.tagName).toBe('H2');
      expect(titleRow.children[1]?.querySelector('[data-testid="machine-picker"][data-size="title"]')).not.toBeNull();
    }
    const selectedOf = (i: number) =>
      rows[i]?.querySelector('[data-testid="machine-picker"]')?.getAttribute('data-selected-id');
    expect([selectedOf(0), selectedOf(1), selectedOf(2)]).toEqual([LOCAL_DEVICE_SCOPE, LOCAL_DEVICE_SCOPE, LOCAL_DEVICE_SCOPE]);

    // 在「提示词」页头上切到 d22:整个资源库(两页)都跟着,已安排仍是本机。
    const d22Row = rows[0]?.parentElement?.parentElement?.querySelector('[data-device-id="d22"]') as HTMLButtonElement;
    await act(async () => d22Row.click());
    expect([selectedOf(0), selectedOf(1), selectedOf(2)]).toEqual(['d22', 'd22', LOCAL_DEVICE_SCOPE]);
  });

  it('资源库:模块层一个选择器在左栏列头下,子页标题旁不画,切换机器仍然生效', async () => {
    mocks.hosts.set('d22', { device: host('d22') });
    const library = freshScope('gugu.library.device');
    const { PageSidebarMenu } = await import('@renderer/lib/components/page-layout');
    const { DeviceScopePicker } = await import('./device-scope-picker');
    await render(
      React.createElement(PageSidebarMenu, {
        title: '资源库',
        header: React.createElement(DeviceScopePicker, { store: library, variant: 'sidebar' }),
        items: [{ id: 'prompts', label: '提示词' }],
        activeId: 'prompts',
        onSelect: () => {},
      }),
      React.createElement(DeviceScopeProvider, {
        store: library,
        inTitle: false,
        children: React.createElement(PageHeader, {
          title: '提示词',
        }),
      })
    );
    const pickers = container.querySelectorAll('[data-testid="machine-picker"]');
    expect(pickers).toHaveLength(1);
    expect(pickers[0]?.closest('[data-slot="page-sidebar-header"]')).not.toBeNull();
    expect(container.querySelector('[data-slot="page-title-row"] [data-testid="machine-picker"]')).toBeNull();
    // 本机:标题里没有连接状态。
    expect(container.querySelector('[data-testid="device-scope-status"]')).toBeNull();
    await act(async () => (container.querySelector('[data-device-id="d22"]') as HTMLButtonElement).click());
    expect(pickers[0]?.getAttribute('data-selected-id')).toBe('d22');
    // 选了别的机器:子页标题里说那台的连接状态,标题本身不说是哪台 ⇒ 带上名字。
    const status = container.querySelector('[data-slot="page-title-row"] [data-testid="device-scope-status"]');
    expect(status?.getAttribute('data-state')).toBe('online');
    expect(status?.textContent).toContain('d22');
  });

  it('#2301 Q5:离线那句只在标题里说(「只读缓存」),正文不再画;连不上 / 读取失败照旧带「再试一次」', async () => {
    mocks.hosts.set('d22', { device: host('d22', { isOnline: false, lastSeenAt: new Date(Date.now() - 120_000).toISOString() }) });
    mocks.states.set('d22', 'offline');
    const store = freshScope('gugu.automations.device');
    store.select('d22');
    const { DeviceScopeNoticeLine } = await import('./device-scope-picker');
    const base = { retry: false, readOnly: true, inHeading: true };
    const page = (cached: boolean, extra: React.ReactNode = null) =>
      React.createElement(DeviceScopeProvider, {
        store,
        children: [
          React.createElement(PageHeader, { key: 'h', title: '已安排' }),
          React.createElement(DeviceScopeNoticeLine, { key: 'n', notice: { ...base, kind: 'offline', text: 'offline line', cached } }),
          extra,
        ],
      });
    await render(page(true));
    const status = () => container.querySelector('[data-slot="page-title-row"] [data-testid="device-scope-status"]');
    expect(status()?.getAttribute('data-state')).toBe('device_offline');
    expect(status()?.textContent).toMatch(/2 分钟前|2 minutes ago/);
    expect(status()?.textContent).toMatch(/只读缓存|Read-only copy/);
    expect(container.querySelector('[data-testid="device-scope-notice"]')).toBeNull();

    // 一份都没有:不说「只读缓存」,只说离线多久。
    await render(page(false));
    expect(status()?.textContent).not.toMatch(/只读缓存|Read-only copy/);
    expect(store.cachedViews).toBe(0);

    // 普通请求失败不是连接状态:那一行连同「再试一次」都在。
    mocks.states.set('d22', 'connected');
    let retried = 0;
    const failed = React.createElement(DeviceScopeNoticeLine, {
      key: 'f',
      notice: { kind: 'unreachable', text: 'unreachable line', retry: true, readOnly: false, inHeading: false, cached: false },
      onRetry: () => { retried += 1; },
    });
    await render(page(false, failed));
    const line = container.querySelector('[data-testid="device-scope-notice"][data-kind="unreachable"]');
    expect(line?.textContent).toContain('unreachable line');
    await act(async () => (line?.querySelector('button') as HTMLButtonElement).click());
    expect(retried).toBe(1);
    mocks.states.delete('d22');
  });
});

describe('每个按机器的页面都挂在模块层、没有第二个选择器(#6264)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const renderer = resolve(here, '../..');
  const read = (path: string) => readFileSync(resolve(renderer, path), 'utf8');

  it('shows one machine on the automations page, picked with the shared scope picker, and keeps the creation sheet picker', () => {
    const source = read('features/automations/components/AutomationsView.tsx');
    expect(source).toContain('<DeviceScopePicker store={automationsDeviceStore} />');
    expect(source).not.toContain('machines.map(');
    expect(source).toMatch(/<CreateAutomationView[\s\S]*devicePicker=\{[\s\S]*<MachinePicker/);
  });

  it('keeps market browsing on the local host without a machine picker', () => {
    const source = read('features/apps/apps-views.tsx');
    expect(source).toContain(': LOCAL_LIBRARY_HOST');
    expect(source).not.toMatch(/DeviceScope(Picker|Provider)/);
  });

  it('旧的几处样子都删了:左栏列头下、搜索框旁、设置行里不再各摆一个', () => {
    expect(read('features/automations/components/AutomationsHeader.tsx')).not.toContain('DeviceScopePicker');
    expect(read('features/automations/components/AutomationsHeader.tsx')).not.toContain('devicePicker');
    expect(read('features/settings/components/SessionSettingsRows.tsx')).not.toContain('DeviceScopePicker');
    expect(read('features/sessions/composer-context-tray.tsx')).not.toContain('ComposerDevicePicker');
  });

  it('选机器的地方全用同一个组件:新建框也是它;会话历史不再选机器(全部机器一起列,机器只是筛选)', () => {
    expect(read('features/session-history/session-history-view.tsx')).not.toContain('<MachinePicker');
    // 新建页与群里建 Agent 是同一块(agent-creation-block.tsx):电脑写在文件夹那一格里,旁边没有电脑选择器(owner 12-06);
    expect(read('features/sessions/new-session-page.tsx')).toContain('<AgentCreationBlock');
    expect(read('features/sessions/group-agent-creation.tsx')).toContain('<AgentCreationBlock');
    expect(read('features/sessions/agent-creation-block.tsx')).not.toContain('ComposerDevicePicker');
  });
});

describe('a chosen machine kept across a restart', () => {
  const roster = (read: boolean, ...ids: string[]) => ({ read, has: (id: string) => ids.includes(id) });

  it('is not known yet before the machine list arrives: nothing falls back to this computer', () => {
    const store = new DeviceScopeStore('test.restart-before-list');
    store.select('d22');
    expect(store.effective(roster(false))).toBeNull();
    expect(store.effective(roster(false, 'd22')), 'a machine already listed is known').toBe('d22');
    expect(store.effective(roster(true, 'd22'))).toBe('d22');
    expect(store.effective(roster(true)), 'listed and gone: this computer').toBe(LOCAL_DEVICE_SCOPE);
    expect(store.selected, 'the choice itself is kept').toBe('d22');
    store.select(LOCAL_DEVICE_SCOPE);
    expect(store.effective(roster(false)), 'this computer needs no list').toBe(LOCAL_DEVICE_SCOPE);
  });
});
