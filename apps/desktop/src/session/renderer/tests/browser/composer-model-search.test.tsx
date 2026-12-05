import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { until } from '../../../../../../../tests/support/awaitCondition'
import { i18n } from '@/i18n'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { ThemeProvider } from '@gugu/session-ui/react/primitives'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { composerModelOptions } from '@renderer/features/sessions/session-config/platform-model-options'
import '@gugu/session-ui/styles/global'
import '@gugu/session-ui/theme/theme.css'
import '@gugu/session-ui/theme/semantic.css'
import '@gugu/session-ui/styles/base.css'
import '@/styles/tokens.css'
import '@renderer/index.css'

// gugu-dev#2311: the desktop model menu filters as the person types, with the phone list's rule (model, provider, group, tag).

let root: Root | null = null
let container: HTMLDivElement | null = null
let previousLanguage = 'zh-CN'

const rowNames = () =>
  [...document.querySelectorAll('[data-slot="composer-model-name"]')].map((node) => node.textContent)

describe('desktop model menu search', () => {
  beforeEach(async () => {
    previousLanguage = i18n.language
    await i18n.changeLanguage('en-US')
    const models = composerModelOptions(
      {
        'gpt-5.6-codex': { name: 'gpt-5.6-codex', description: 'For long coding runs' },
        'gpt-5.6-sol': { name: 'GPT-5.6 Sol' },
      },
      [{ id: 'glm-5.2', displayName: 'GLM 5.2', protocol: 'anthropic-messages', creditMultiplier: 0.55, contextWindow: 200_000, reasoningEfforts: null }],
      { ownTierLabel: 'Your Codex models' }
    )
    container = document.createElement('div')
    container.className = 'emlight gugu-skin bg-background'
    document.body.classList.add('emlight', 'gugu-skin')
    document.body.appendChild(container)
    root = createRoot(container)
    root.render(
      <SessionLocalizationProvider>
        {/* ThemeProvider brings the scroll area's styles: the list's reserved scrollbar gutter is part of the alignment. */}
        <ThemeProvider theme="light">
          <ChatComposer modelOptions={models} selectedModel="platform:glm-5.2" onModelChange={() => {}}
            onSubmit={() => {}} onStop={() => {}} />
        </ThemeProvider>
      </SessionLocalizationProvider>
    )
    await until('model trigger mounted', () => document.querySelector('[data-testid="composer-model-trigger"]') != null)
  })

  afterEach(async () => {
    await i18n.changeLanguage(previousLanguage)
    document.body.classList.remove('emlight', 'gugu-skin')
    root?.unmount()
    container?.remove()
  })

  it('narrows the rows by model or source and says when none match', async () => {
    await page.getByTestId('composer-model-trigger').click()
    await until('all rows listed', () => rowNames().length === 3)
    const search = page.getByTestId('composer-model-search')
    await expect.element(search).toHaveAttribute('placeholder', 'Search models')

    // The magnifier and the typed text start where a row's icon and name start; the row sits on the panel's surface.
    const left = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().left
    const field = document.querySelector<HTMLInputElement>('[data-testid="composer-model-search"]')!
    expect(Math.abs(left('[data-slot="combobox-content"] [data-slot="input-group"] [data-align="inline-start"] > span')
      - left('[data-slot="composer-model-icon"]'))).toBeLessThanOrEqual(0.5)
    expect(Math.abs(field.getBoundingClientRect().left + parseFloat(getComputedStyle(field).paddingLeft)
      - left('[data-slot="composer-model-name"]'))).toBeLessThanOrEqual(0.5)
    expect(getComputedStyle(field.closest('[data-slot="input-group"]')!).backgroundColor).toBe('rgba(0, 0, 0, 0)')

    await userEvent.type(search, 'sol')
    await until('name match', () => rowNames().join() === 'GPT-5.6 Sol')

    await userEvent.clear(search)
    await userEvent.type(search, 'coding')
    await until('description match', () => rowNames().join() === 'gpt-5.6-codex')

    // Who offers a model matches too: the platform rows carry the Gugu group label.
    await userEvent.clear(search)
    await userEvent.type(search, 'gugu')
    await until('source match', () => rowNames().join() === 'GLM 5.2')

    await userEvent.clear(search)
    await userEvent.type(search, 'zzz')
    await until('no rows', () => rowNames().length === 0)
    await expect.element(page.getByText('No matching models')).toBeVisible()
  })
})
