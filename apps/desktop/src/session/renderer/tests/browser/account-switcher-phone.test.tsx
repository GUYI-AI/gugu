import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { createRoot, type Root } from 'react-dom/client'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import '@/i18n/registerMainCatalog'
import '@/styles/tokens.css'

const listed = vi.hoisted(() => [
  { accountId: 'a', email: null, phone: '+86 138 **** 8000', space: { kind: 'personal' as const, name: null } },
  { accountId: 'b', email: null, phone: '+86 139 **** 1234', space: { kind: 'personal' as const, name: null } },
])
vi.mock('@/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/platform')>()
  return { ...actual, platform: { ...actual.platform, listPageSignIns: async () => listed, openPageSignIn: async () => null } }
})
const { useOtherSpaces } = await import('@/components/me/spaceRowHooks')

let root: Root, host: HTMLDivElement
afterEach(() => { root.unmount(); host.remove() })

it('says which phone account a row is by its masked number', async () => {
  await i18n.changeLanguage('zh-CN')
  function Rows() {
    return <ul>{useOtherSpaces('shown').map(row => <li key={row.space.accountId}>{row.title}|{row.subtitle}</li>)}</ul>
  }
  await page.viewport(400, 300)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  root.render(<Rows />)
  await until('both rows are listed', () => host.querySelectorAll('li').length === 2)
  expect([...host.querySelectorAll('li')].map(item => item.textContent)).toEqual(['个人|+86 138 **** 8000', '个人|+86 139 **** 1234'])
})
