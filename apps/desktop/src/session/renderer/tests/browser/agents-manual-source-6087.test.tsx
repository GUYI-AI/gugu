/**
 * #6087 「手动指定」指定过之后必须还能改回来 —— 用户填进去的那个值不许成为单程票。
 *
 * owner 原话:「手动指定如果指定过了,点击手动指定就有问题了变得没反应」。票里那台机器上,
 * 手动指定的 `/Users/apple/.local/bin/reclaude` 是他真正在跑的那一份:回不到那个值 = 改不了
 * 也看不见,是死胡同,不是小别扭。
 *
 * 入口又换过一次位置(owner 2026-09-22):来源只有三种 —— 本机找到的 / 咕咕管理 / 自定义路径,
 * 面板上三行并列,「自定义路径」那一行右边是「指定… / 修改」。判据跟着走到那条路上,守的事实
 * 一个字没变:点那个按钮,输入框出来,**并且带着上次填的那个值**。
 *
 * **为什么必须真 Chromium**:判的是「点下去之后屏幕上多了什么」,而那一下要先穿过 Base UI 的
 * 折叠面板。jsdom 里没有真实排版就没有它;类型检查更照不出 —— `isManualRef(...)` 恒为假
 * 不是类型错误。
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'

import type { Installation, InstallOption } from '@shared/core/agents/agent-payload'

/** 手动指定留下的那条记录。`resolveActiveInstallation` 找它只看 `id`,不看值 —— 洞就在这儿。 */
function manualInstall(id: 'path' | 'cli', value: string): Installation {
  return {
    id,
    realpath: value,
    pathEntry: value,
    isActive: false,
    manageable: true,
    provenance: { kind: 'manual', confidence: 'confirmed' },
    status: 'available',
    version: '1.0.0',
    latestVersion: null,
    updateAvailable: false,
  }
}

const installations: Installation[] = []
const setUsedCalls: unknown[] = []
const installCalls: unknown[] = []
let installSucceeds = true

const vm = {
  data: null,
  get installations() {
    return installations
  },
  used: undefined as unknown,
  installProgress: null,
  cancelInstall: async () => false,
  status: 'available' as const,
  isInstalling: false,
  isUpdating: false,
  isUninstalling: false,
  lastInstallError: null,
  lastUpdateError: null,
  lastInstallSucceededAt: null,
  statusFailure: null as Error | null,
  installingMethod: undefined,
  installingRegistry: undefined,
  updatingMethod: undefined,
  uninstallingMethod: undefined,
  install: async () => {
    installCalls.push(true)
    return installSucceeds
  },
  update: async () => {},
  uninstall: async () => {},
  setUsed: async (selection: unknown) => {
    setUsedCalls.push(selection)
  },
  refresh: async () => {},
  fetchLatestVersion: async () => {},
  probeOverride: async () => null,
}

vi.mock('@renderer/lib/stores/use-agent-installation-statuses', () => ({
  useAgentInstallationStatus: () => vm,
  useInstallSourceVersions: () => ({ state: 'value', value: undefined, stale: false, error: null }),
}))

const { InstallSection } = await import('@renderer/features/settings/agents-page/InstallSection')
// app-state-ref is bound when app-state loads; this import loaded app-state only through remote-hosts-store.
await import('@renderer/lib/stores/app-state')
const { SessionLocalizationProvider } = await import('@renderer/localization/localization-provider')
await import('@renderer/index.css')

const installOptions: InstallOption[] = [
  { method: 'mise', command: 'mise install npm:claude-code', recommended: true },
]

let root: Root
let host: HTMLDivElement

/** 主题变量挂在 emlight/emdark 上;少了它卡片的底色/层级算不出来。宽度取面板常规宽。 */
beforeEach(() => {
  host = document.createElement('div')
  host.className = 'gugu-skin emlight'
  host.style.width = '520px'
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  root.unmount()
  host.remove()
  vm.statusFailure = null
  installations.length = 0
  setUsedCalls.length = 0
  installCalls.length = 0
  installSucceeds = true
})

function mount(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  root.render(
    <QueryClientProvider client={client}>
      <SessionLocalizationProvider>
        <InstallSection agentId="claude" agentPayload={undefined} installOptions={[...installOptions]} />
      </SessionLocalizationProvider>
    </QueryClientProvider>
  )
}

/** 点「自定义路径」那一行的「指定… / 修改」,和用户点的是同一下。 */
async function openManual(): Promise<void> {
  await userEvent.click(page.getByTestId('manual-override-open'))
}

it('手动指定过一个能跑的路径之后,再点那一项输入框带着那个路径回来', async () => {
  const reclaude = '/Users/apple/.local/bin/reclaude'
  installations.push(manualInstall('path', reclaude))
  vm.used = { kind: 'path', path: reclaude }
  mount()
  await openManual()

  const input = page.getByTestId('manual-override-input')
  await until('input is in the document', () => input.query() != null)
  expect(((await input.element()) as HTMLInputElement).value).toBe(reclaude)
})

it('上次填的是命令名时同样带回来 —— ❌ 不是一个空框', async () => {
  // 坏版本里输入框出得来(找不到 `id:'path'`),但 `initialValue` 取的是 `initialPath`,
  // 框是空的 —— 用户填过的东西照样丢。
  installations.push(manualInstall('cli', 'reclaude'))
  vm.used = { kind: 'cli', command: 'reclaude' }
  mount()
  await openManual()

  const input = page.getByTestId('manual-override-input')
  await until('input is in the document', () => input.query() != null)
  expect(((await input.element()) as HTMLInputElement).value).toBe('reclaude')
})

it('阴控:没点「修改」时输入框不在 —— 那一行只显示在用的路径', async () => {
  // 否则上面两条绿只说明「这张卡永远都在」,而不是「点那个按钮才出来」。
  const reclaude = '/Users/apple/.local/bin/reclaude'
  installations.push(manualInstall('path', reclaude))
  vm.used = { kind: 'path', path: reclaude }
  mount()

  // 先等这张卡真的渲出来(那一行在),再判输入框不在 —— 否则「还没渲」也会让「不在」成立。
  const row = page.getByTestId('manual-override-open')
  await until('custom source row renders', () => row.query() != null)
  expect(page.getByTestId('manual-override-input').query(), '没点「修改」时输入框不该在').toBeNull()
  expect(host.textContent).toContain('Custom path')
  expect(host.textContent).toContain(reclaude)
})

it('shows the local program version and keeps manual configuration reachable in Advanced', async () => {
  installations.push(brewCopy())
  vm.used = undefined
  mount()
  const local = page.getByRole('radio', { name: /Installed on this computer/ })
  await expect.element(local).toBeChecked()
  expect(local.element().parentElement?.textContent).toContain('v2.1.280')
  await openManual()
  await expect.element(page.getByTestId('manual-override-input')).toBeVisible()
})

function brewCopy(): Installation {
  return {
    id: '/opt/homebrew/Cellar/claude/2.1.280/bin/claude',
    realpath: '/opt/homebrew/Cellar/claude/2.1.280/bin/claude',
    pathEntry: '/opt/homebrew/bin/claude',
    isActive: true,
    manageable: false,
    provenance: { kind: 'homebrew', confidence: 'confirmed' },
    status: 'available',
    version: '2.1.280',
    latestVersion: null,
    updateAvailable: false,
  }
}

it('上次指定的自定义路径切走之后还在那一行里,点一下就切回去', async () => {
  installations.push(brewCopy(), manualInstall('cli', 'my-wrapper'))
  vm.used = { kind: 'auto' }
  mount()

  await expect.element(page.getByRole('radio', { name: /Installed on this computer/ })).toBeChecked()
  await userEvent.click(page.getByRole('button', { name: 'Switch', exact: true }))
  expect(setUsedCalls.at(-1)).toEqual({ kind: 'cli', command: 'my-wrapper' })
})

it('面板开着时把咕咕那份卸掉:「在用」落回本机找到的,不是三行都空着', async () => {
  const managed: Installation = {
    id: '/gugu-home/agents/mise-bin/claude',
    realpath: '/gugu-home/agents/mise-bin/claude',
    pathEntry: null,
    isActive: false,
    manageable: true,
    provenance: { kind: 'mise', confidence: 'confirmed', ours: true },
    status: 'available',
    version: '2.1.281',
    latestVersion: null,
    updateAvailable: false,
  }
  installations.push(brewCopy(), managed)
  vm.used = { kind: 'method', method: 'mise' }
  mount()
  await expect.element(page.getByRole('radio', { name: /Managed by Gugu/ })).toBeChecked()

  // 卸掉:副本少了一份,存下的选择还是「咕咕管理」(运行时据此落回自动嗅探)。
  installations.splice(installations.indexOf(managed), 1)
  // 真 app 里是数据层的变化触发重绘;这里换一个无关的 prop 逼它重绘,**保留**组件自己的状态。
  mount()

  // 重绘是异步的 —— 用会重试的断言等它落定。
  await expect.element(page.getByRole('radio', { name: /Installed on this computer/ })).toBeChecked()
})

it('读到过的安装情况再读没成:照旧画着,旁边说一句、带重试(❌ 上次的当成现在的)', async () => {
  vm.statusFailure = new Error('machine gone')
  mount()
  await until('the failure is said', () => host.querySelector('[data-refresh-failed]') != null)
  expect(host.querySelector('[data-refresh-failed] button')).not.toBeNull()
})

const named = () => ({ ...manualInstall('cli', 'my-wrapper'), latestVersion: '2.0.0', updateAvailable: true })
const switchButton = () => page.getByRole('button', { name: 'Install and switch', exact: true })
const dialog = () => page.getByTestId('agent-switch-confirmation')

it.each([
  ['装好了才换过去', true, [{ kind: 'method', method: 'mise' }]],
  ['装失败,指定的命令原样', false, []],
])('指定了命令、有新版本:按钮是「安装并切换」,确认后%s', async (_label, succeeds, written) => {
  installSucceeds = succeeds
  installations.push(named())
  vm.used = { kind: 'cli', command: 'my-wrapper' }
  mount()

  await userEvent.click(switchButton())
  await expect.element(dialog()).toHaveTextContent('not your my-wrapper')
  expect(installCalls, '问完之前什么都不装').toHaveLength(0)
  await userEvent.click(dialog().getByRole('button', { name: 'Install and switch' }))
  await until('install ran', () => installCalls.length === 1)
  await expect.poll(() => setUsedCalls).toEqual(written)
})

it('确认框里点取消:不装、不换', async () => {
  installations.push(named())
  vm.used = { kind: 'cli', command: 'my-wrapper' }
  mount()

  await userEvent.click(switchButton())
  await userEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
  await expect.poll(() => dialog().query()).toBeNull()
  expect(installCalls).toHaveLength(0)
  expect(setUsedCalls).toHaveLength(0)
})

it.each([
  ['没指定过', { kind: 'auto' }],
  ['在「本机已安装」上点过(钉住那一份)', { kind: 'pinned', realpath: '/opt/homebrew/Cellar/claude/2.1.280/bin/claude' }],
])('用着本机那份、%s:同一个按钮和确认,不点路径的名', async (_label, used) => {
  installations.push({ ...brewCopy(), latestVersion: '2.1.358', updateAvailable: true })
  vm.used = used
  mount()

  await userEvent.click(switchButton())
  await expect.element(dialog()).toHaveTextContent('not the one installed on this computer')
})

it('指定的命令不在了:说出是哪一个,能换到本机那份,也能「安装并切换」', async () => {
  installations.push(brewCopy(), { ...manualInstall('cli', 'my-wrapper'), status: 'missing', version: null })
  vm.used = { kind: 'cli', command: 'my-wrapper' }
  mount()

  await expect.element(switchButton()).toBeVisible()
  expect(host.textContent).toContain('Selected program not found')
  expect(host.textContent).not.toContain('Not installed')
  await userEvent.click(page.getByRole('radio', { name: /Installed on this computer/ }).element().closest('label')!)
  // 本机那份就是自动嗅探:什么都不点名。
  await expect.poll(() => setUsedCalls).toEqual([null])
})
