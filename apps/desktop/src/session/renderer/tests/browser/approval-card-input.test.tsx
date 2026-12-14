import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished } from 'vitest'
import { userEvent } from 'vitest/browser'
import { ChatComposer } from '@gugu/session-ui/react/components'
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider'
import { until } from '../../../../../../../tests/support/awaitCondition'

it('Space activates a focused approval button; a letter still starts a refusal note', async () => {
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  onTestFinished(() => { root.unmount(); box.remove() })
  const answers: string[] = []
  const request = { requestId: 'r', title: 'Proceed?', options: [
    { kind: 'allow_once', optionId: 'yes', name: 'Yes' }, { kind: 'reject_once', optionId: 'no', name: 'No' },
  ] }
  root.render(<SessionLocalizationProvider>
    <ChatComposer permissionRequest={request} onResolvePermission={id => { answers.push(id) }} onSubmit={() => {}} />
  </SessionLocalizationProvider>)
  const button = () => box.querySelector<HTMLButtonElement>('[data-option-kind="allow_once"]')
  await until('choice ready', () => !!button())
  button()!.focus()
  await userEvent.keyboard('n')
  expect(box.querySelector('textarea')?.value).toBe('n')
  expect(answers).toEqual([])
  await userEvent.keyboard('{Escape}')
  button()!.focus()
  await userEvent.keyboard('{Space}')
  expect(answers).toEqual(['yes'])
})
