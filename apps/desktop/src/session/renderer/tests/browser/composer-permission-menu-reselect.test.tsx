import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { page } from 'vitest/browser'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { i18n } from '@/i18n'
import { until, untilStable } from '../../../../../../../tests/support/awaitCondition'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

let root: Root, container: HTMLDivElement, language: string
beforeEach(async () => {
  language = i18n.language
  await i18n.changeLanguage('zh-CN')
  await page.viewport(1100, 800)
  container = document.createElement('div')
  container.style.cssText = 'width:650px;position:absolute;left:100px;bottom:30px'
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => { root.unmount(); container.remove(); await i18n.changeLanguage(language) })

const options = {
  'read-only': { name: '只读', description: '只读说明' },
  edit: { name: '编辑', description: '编辑说明' },
  'full-access': { name: '完全访问', description: '完全访问说明', destructive: true },
}
const composer = (selected: string) => (
  <SessionLocalizationProvider><ChatComposer permissionModeOptions={options}
    selectedPermissionMode={selected} onPermissionModeChange={() => {}} onSubmit={() => {}} onStop={() => {}} /></SessionLocalizationProvider>
)

// A session's tier can change after the composer mounted (the provider confirms another mode). The menu has no search
// field under 11 choices, so nothing the person typed can narrow it: every choice must still be listed.
it('lists every permission choice after the selection changed since mount', async () => {
  root.render(composer('read-only'))
  await until('permission trigger', () => container.querySelector('[data-slot="composer-permission-mode"]') != null)
  root.render(composer('edit'))
  await until('trigger follows', () => container.querySelector('[data-slot="composer-permission-mode"]')?.textContent === '编辑')
  await page.getByText('编辑', { exact: true }).click()
  await until('permission menu mounted', () => document.querySelector('[data-slot="combobox-content"]') != null)
  await untilStable('options settle', () => document.querySelectorAll('[role="option"]').length)
  expect([...document.querySelectorAll('[role="option"]')].map(o => o.textContent)).toEqual(['只读', '编辑', '完全访问'])
})
