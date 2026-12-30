import { expect, it, vi } from 'vitest'
import { answerWith, endFor } from '../../../../apps/desktop/electron/foundation/server/window-calls'
import type { WindowAnswers } from '../../../../apps/desktop/electron/server/window-capabilities'

const table = () => ({
  appListChanged: { answer: vi.fn(async () => undefined), gone: null },
  taskPage: { answer: vi.fn(async () => 'title'), gone: vi.fn() },
  password: { answer: vi.fn(async () => ({ result: 1 })), gone: vi.fn() },
}) satisfies Partial<WindowAnswers>

it('answers by the line of that name, for the account the link names', async () => {
  const answers = table()
  await expect(answerWith(answers, 'taskPage', { op: 'title', sessionId: 's' }, 'account-a')).resolves.toBe('title')
  expect(answers.taskPage.answer).toHaveBeenCalledExactlyOnceWith({ op: 'title', sessionId: 's' }, 'account-a')
  expect(answers.password.answer).not.toHaveBeenCalled()
})

// The name comes over the link: what every object has is no line of the table.
it.each(['nothing', 'constructor', 'toString', '__proto__', ''])('refuses %j, which no line has', (method) => {
  let refusal: unknown
  try { answerWith(table(), method, {}, 'account-a') } catch (error) { refusal = error }
  expect(refusal).toMatchObject({ code: 'unknown_method' })
})

it('ends, once each and for that account, what the lines say outlives a question', () => {
  const answers = table()
  endFor(answers, 'account-a')
  expect(answers.taskPage.gone).toHaveBeenCalledExactlyOnceWith('account-a')
  expect(answers.password.gone).toHaveBeenCalledExactlyOnceWith('account-a')
})
