// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { groupJoinError } from '@/lib/agents/groupAgentJoinService'

it('a bot refused by a full bot cap is told why, in the database’s own sentence', () => {
  const sentence = '群机器人已到上限（6/6）。请移出不用的机器人。'
  expect(groupJoinError({ message: sentence }).message).toBe(sentence)
})
