import { expect, it, vi } from 'vitest'
import { checkedLink, installInteractionPolicy, currentInteractionPolicy, type InteractionPolicy } from '@/lib/interactionPolicy'

const policy = (accountId:string):InteractionPolicy => ({
  accountId, preview:'full',compactAttribution:false,exportRoster:'Export',exportGroup:vi.fn(),messageActions:()=>({}),
})

it('does not carry delayed link approval over to a different account', async () => {
  const open = vi.fn()
  checkedLink('https://example.invalid',false,open)
  expect(open).toHaveBeenCalledTimes(1)
  const check = Promise.withResolvers<boolean>()
  const remove = installInteractionPolicy({ ...policy('a'),checkLink:()=>check.promise })
  checkedLink('https://example.invalid',true,open)
  const cleanup = installInteractionPolicy(policy('b'))
  try {
    remove()
    check.resolve(true)
    await check.promise
    expect(currentInteractionPolicy()?.accountId).toBe('b')
    expect(open).toHaveBeenCalledTimes(1)
  } finally { cleanup() }
  expect(currentInteractionPolicy()).toBeUndefined()
})
