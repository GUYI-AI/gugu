// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { TeamChoiceList } from '../../ui/TeamChoiceList'
import type { TeamChoice } from '../../domain/types'
import { clickElement, createReactHarness, typeInto } from '../../../../../tests/support/testHarness'

it.each([
  ['İ🌟 Studio', '🌟', '🌟'],
  ['İ🌟 Studio', 'İ', 'İ'],
  ['İ🌟 Studio', 'studio', 'Studio'],
  ['Cafe\u0301 Lab', 'cafe', 'Cafe\u0301'],
  ['Blue Sky / Blue Sky', ' blue sky ', 'Blue Sky'],
])('highlights the first complete match in %s for "%s" and selects the same team', async (name, query, expected) => {
  const choices = Array.from({ length: 7 }, (_, i): TeamChoice => ({
    team_id: String(i), team_name: i === 3 ? name : 'Other', role: 'member', member_state: 'active', region: 'cn',
  }))
  const choose = vi.fn(async () => {})
  const harness = createReactHarness()
  try {
    await harness.render(<TeamChoiceList choices={choices} busy={false} onChoose={choose} onChangeEmail={vi.fn()} />)
    await typeInto(harness.container.querySelector('input')!, query)
    const rows = harness.container.querySelectorAll<HTMLButtonElement>('.gg-team-choice-row')
    expect(rows).toHaveLength(1)
    const label = rows[0].querySelector('.gg-team-choice-name')!
    expect(label.textContent).toBe(name)
    expect(label.querySelector('mark')?.textContent).toBe(expected)
    if (name.startsWith(expected)) expect(label.firstChild?.nodeName).toBe('MARK')
    await clickElement(rows[0])
    expect(choose).toHaveBeenCalledExactlyOnceWith('3')
  } finally {
    harness.cleanup()
  }
})
