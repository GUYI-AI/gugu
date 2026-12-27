/**
 * #5707 侧栏顶栏的搜索图标:快捷键用普通提示浮层说 —— 真 Chromium、真 CSS、真组件。
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { appSettingsModel, LOCAL_SETTINGS_HOST_KEY } from '@renderer/features/settings/app-settings-client'

// 搜索行点下去打开 ⌘K 那个面板(弹窗注册表会把整棵 app-state 建起来,那些要 IPC)—— 这条测试只看快捷键怎么说,给一个不开窗的替身。
vi.mock('@renderer/lib/modal/modal-provider', () => ({ useShowModal: () => () => {} }))

import { SidebarMenu } from '@renderer/features/sidebar/sidebar-primitives'
import { SidebarSearchTrigger } from '@renderer/features/sidebar/sidebar-search-trigger'
import { Tooltip } from '@/components/ui/Tooltip'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import '@/styles/tokens.css'
import '@renderer/index.css'
import { followRendererSession } from '@/lib/replica'

followRendererSession('SIGNED_IN', 'me')

let root: Root
let host: HTMLDivElement
let pointerPark: HTMLElement

beforeEach(async () => {
  // This device's keyboard settings, read: no custom bindings (the shortcut labels are drawn only once they are read).
  appSettingsModel.set(['keyboard', LOCAL_SETTINGS_HOST_KEY], { value: {}, defaults: {}, overrides: {} })
  host = document.createElement('div')
  // 主题变量挂在 emlight/emdark 上(lib/theme/host-theme.ts);少了它浮层的颜色算不出来。
  // 宽度取侧栏常规宽,行才按产品里的样子排。
  host.className = 'gugu-skin emlight'
  host.style.width = '260px'
  document.body.append(host)
  root = createRoot(host)
  // 真指针跨用例保留坐标；必须在挂载之前挪开，否则「静止态」可能已经开始淡入。
  pointerPark = park()
  await userEvent.hover(pointerPark)
})

afterEach(() => {
  root.unmount()
  host.remove()
  pointerPark.remove()
})

function mount(): void {
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionLocalizationProvider>
        <Tooltip.Provider>
          <SidebarMenu>
            <SidebarSearchTrigger />
          </SidebarMenu>
        </Tooltip.Provider>
      </SessionLocalizationProvider>
    </QueryClientProvider>
  )
}

/** 一块谁也不挡的角落,用来把真指针挪出侧栏(它跨用例留在原地)。 */
function park(): HTMLElement {
  const el = document.createElement('div')
  el.style.cssText = 'position:fixed;right:0;bottom:0;width:120px;height:120px'
  document.body.append(el)
  return el
}

it.each(['hover', 'focus'])('shows the search shortcut on %s in the narrow sidebar', async (interaction) => {
  host.style.width = '200px'
  mount()
  const search = page.getByTestId('sidebar-search-trigger')
  const tooltip = () => document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]')
  await expect.element(search).toHaveAccessibleName(/^(?:Search agents|搜索智能体)$/)
  expect(tooltip()).toBeNull()
  if (interaction === 'hover') {
    await search.hover()
  } else {
    await userEvent.tab()
    await expect.element(search).toHaveFocus()
  }
  await until('search tooltip mounted', () => tooltip() !== null)
  await expect.element(tooltip()!).toBeVisible()
  expect(tooltip()!.textContent).toMatch(/^(?:Search agents|搜索智能体) \((?:⇧⌘F|Ctrl\+Shift\+F)\)$/)
})
