import { describe, expect, it } from 'vitest'
import { installIdentityDirectoryBridge, publishIdentityDirectory, readIdentityDirectoryBridge } from './identityDirectoryBridge'

const host = () => {
  const window = {} as Window
  installIdentityDirectoryBridge(window)
  return readIdentityDirectoryBridge(window)!
}

describe('identity directory bridge', () => {
  it('reads who was asked for between one account\'s store closing and the next one opening', () => {
    const bridge = host()
    const first: string[][] = [], second: string[][] = []
    publishIdentityDirectory({}, ids => first.push([...ids]))
    publishIdentityDirectory(null, null)

    bridge.ensure(['me'])
    bridge.ensure(['me', 'colleague'])
    publishIdentityDirectory({}, ids => second.push([...ids]))
    publishIdentityDirectory({}, ids => second.push([...ids]))

    expect(first).toEqual([])
    expect(second).toEqual([['me', 'colleague']])
  })
})
