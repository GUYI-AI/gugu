import { expect, it } from 'vitest'
import { presentAgentStatus } from '@gugu/core/shared/agentStatusPresentation'
import { displayStatusOf, labelOfDisplayStatus } from '@gugu/core/shared/ui/agentConversationStatusModels'

it('says a start that continues the engine session as resuming, everywhere the starting word is said', () => {
  const resuming = presentAgentStatus({ reading: null, reachability: 'online', lifecycle: 'resuming' })
  expect(resuming).toEqual({ tone: 'resuming', label: 'resuming', animate: false, emphasis: false })
  expect(displayStatusOf(resuming.tone)).toBe('resuming')
  expect(labelOfDisplayStatus('resuming')).toBe('resuming')
  expect(presentAgentStatus({ reading: null, reachability: 'online', lifecycle: 'starting' }).label).toBe('starting')
})
