// @vitest-environment jsdom
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { commitRef } from '@shared/core/git/utils'
import { DiffTabResource } from '@renderer/features/sessions/diff-view/stores/diff-tab-resource'
import { DiffToolbar } from '@renderer/features/sessions/diff-view/main-panel/diff-toolbar'

vi.mock('@renderer/features/sessions/session-view-context', () => ({
  useWorkspaceSurface: () => ({ diffView: { diffStyle: 'unified', setDiffStyle: () => {} } }),
}))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }))

const host = document.body.appendChild(document.createElement('div'))
const root = createRoot(host)
afterEach(() => flushSync(() => root.render(null)))
const show = (path: string) => {
  const tab = new DiffTabResource('change', { path, diffGroup: 'disk', originalRef: commitRef('HEAD') })
  flushSync(() => root.render(<DiffToolbar tab={tab} />))
  return [...host.querySelectorAll('button')].map(button => [button.getAttribute('aria-label') ?? button.textContent, button.getAttribute('aria-pressed')])
}

it('names both layouts and marks the one in use', () => {
  expect(show('a.ts')).toEqual([['diff.unified', 'true'], ['diff.split', 'false']])
})

it.each(['a.png', 'a.woff2'])('offers no layout for %s, which has no lines to lay out', path => {
  expect(show(path)).toEqual([])
})
