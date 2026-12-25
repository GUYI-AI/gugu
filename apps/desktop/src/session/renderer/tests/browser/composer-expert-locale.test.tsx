import { afterEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { createRoot, type Root } from 'react-dom/client'
import { until } from '../../../../../../../tests/support/awaitCondition'
import type { Expert, ExpertCatalog } from '@/lib/experts'

const ui: Expert = {
  id: 'ui', kind: 'expert', name: 'UI 设计师', profession: '界面设计', category: 'product_design', description: '照需求出高保真稿，带组件规范',
  tags: ['设计系统', '组件库', '多端适配'], quickPrompts: ['把这个需求画成三屏稿', '给按钮和表单定一套规范', '这页在手机上怎么排'], summary: '先问清给谁用、在哪用，再出稿。',
  avatar: null, teamLeadId: null, teamMemberIds: [], mine: false, marketId: 'ui', installedVersion: '1.0.0', market: null,
  localized: { 'en-US': {
    name: 'UI Designer', profession: 'Interface design', description: 'High-fidelity mocks from a brief, with component specs',
    tags: ['Design systems', 'Component libraries', 'Responsive layout'],
    quickPrompts: ['Draw this brief as three screens', 'Set rules for our buttons and forms', 'How should this page lay out on a phone'],
    summary: 'Asks who it is for and where it is used before drawing.',
  } },
}
// An account's own expert, saved by its agent: one language, shown as written in every UI language.
const mine: Expert = {
  id: 'mine', kind: 'expert', name: '我的周报助手', profession: '周报', category: 'content', description: '每周五写周报',
  tags: ['a', 'b', 'c'], quickPrompts: ['写本周周报', '列下周计划', '总结三句话'], summary: null, avatar: null, teamLeadId: null, teamMemberIds: [], mine: true, marketId: null, installedVersion: null, market: null, localized: {},
}
const fe: Expert = {
  ...ui, id: 'fe', name: '前端工程师', profession: '界面开发', category: 'engineering',
  localized: { 'en-US': { ...ui.localized['en-US']!, name: 'Frontend Engineer', profession: 'UI development', tags: ['React', 'Motion', 'Accessibility'] } },
}
// A team whose English name and members run longer than the Chinese: its card must not cut them.
const site: Expert = {
  ...ui, id: 't2', kind: 'team', name: '官网改版团', teamLeadId: 'ui', teamMemberIds: ['fe'],
  localized: { 'en-US': { ...ui.localized['en-US']!, name: 'Website Redesign Team' } },
}
const CATALOG: ExpertCatalog = { experts: [ui, mine, fe, site], byId: { ui, mine, fe, t2: site }, usedAt: {} }

// The catalog is a backend read; what is judged here is which language its texts are shown in.
vi.mock('@/lib/replica', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/replica')>(),
  // The account's experts; the market has none more.
  useReplica: (source: { name: string }) => ({ state: 'value', value: source.name.startsWith('expertCatalog') ? CATALOG : [], stale: false, error: null }),
}))

import { setLocalePreference } from '@/i18n'
import { ComposerExpertPicker } from '@renderer/features/sessions/composer-expert-picker'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import '@/styles/tokens.css'
import '@renderer/index.css'

/** The new-agent expert picker reads in the UI's language: a market expert's English in English, its own text in Chinese. */

let root: Root | null = null
let container: HTMLDivElement | null = null

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="composer-expert-row"]')].map((row) => row.textContent)
const card = () => document.querySelector<HTMLElement>('[data-testid="composer-expert-preview"]')

async function open(locale: 'en-US' | 'zh-CN', choice: Expert | null = null) {
  setLocalePreference(locale)
  container = document.createElement('div')
  container.style.cssText = 'position:fixed;left:24px;bottom:24px'
  document.body.appendChild(container)
  root = createRoot(container)
  // The app's portal layer (embedded.tsx): menus and cards are drawn into it.
  root.render(
    <UiPortalContainerProvider value={document.body}>
      <SessionLocalizationProvider>
        <ComposerExpertPicker choice={choice} onPick={() => {}} onOpenMarket={() => {}} />
      </SessionLocalizationProvider>
    </UiPortalContainerProvider>,
  )
  await until('expert trigger mounted', () => document.querySelector('[data-testid="composer-expert-trigger"]') != null)
  await userEvent.click(document.querySelector<HTMLElement>('[data-testid="composer-expert-trigger"]')!)
  await until('expert menu lists rows', () => rows().length === 3)
}

async function hover(name: string) {
  await userEvent.hover([...document.querySelectorAll<HTMLElement>('[data-testid="composer-expert-row"]')].find((row) => row.textContent?.includes(name))!)
  await until('preview card shown', () => card()?.textContent?.includes(name) === true)
}

describe('expert picker language', () => {
  afterEach(() => {
    root?.unmount()
    container?.remove()
    root = null
    container = null
  })

  it('shows a market expert in English in an English UI: name, profession, description, its prompts', async () => {
    await open('en-US')
    expect(rows()[1]).toContain('UI Designer')
    expect(rows()[1]).toContain('Interface design')
    expect(rows()[1]).toContain('High-fidelity mocks from a brief, with component specs')
    expect(rows()[1]).not.toMatch(/[一-鿿]/)
    await hover('UI Designer')
    expect(card()!.textContent).toContain('Try asking')
    for (const prompt of ui.localized['en-US']!.quickPrompts) expect(card()!.textContent).toContain(prompt)
    expect(card()!.textContent).not.toMatch(/[一-鿿]/)
  })

  it('finds a market expert by its English words in an English UI', async () => {
    await open('en-US')
    await userEvent.type(document.querySelector<HTMLElement>('[data-testid="composer-expert-search"]')!, 'responsive')
    await until('search narrows to one row', () => rows().length === 1)
    expect(rows()[0]).toContain('UI Designer')
  })

  it('names the chosen expert on the chip in the UI language', async () => {
    await open('en-US', ui)
    expect(document.querySelector('[data-testid="composer-expert-trigger"]')!.textContent).toContain('UI Designer')
  })

  it('keeps an account\'s own expert as written', async () => {
    await open('en-US')
    expect(rows()[0]).toContain('我的周报助手')
  })

  it('is unchanged in a Chinese UI', async () => {
    await open('zh-CN')
    expect(rows()[1]).toContain('UI 设计师')
    expect(rows()[1]).toContain('照需求出高保真稿，带组件规范')
    await hover('UI 设计师')
    for (const prompt of ui.quickPrompts) expect(card()!.textContent).toContain(prompt)
  })

  it('shows an English team\'s card whole: its name on up to two lines, each member\'s name in full', async () => {
    await open('en-US')
    await userEvent.click(document.querySelector<HTMLElement>('[data-testid="composer-expert-tab-team"]')!)
    await until('team row', () => rows().length === 1)
    await hover('Website Redesign Team')
    const name = card()!.querySelector<HTMLElement>('[data-testid="composer-expert-preview-name"]')!
    expect(name.textContent).toBe('Website Redesign Team')
    expect(name.scrollHeight).toBeLessThanOrEqual(name.clientHeight + 1)
    expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth + 1)
    const members = [...card()!.querySelectorAll<HTMLElement>('[data-testid="composer-expert-preview-member"]')]
    expect(members.map((member) => member.textContent)).toEqual(['UI Designer', 'Frontend Engineer'])
    for (const member of members) expect(member.scrollWidth).toBeLessThanOrEqual(member.clientWidth + 1)
  })
})
