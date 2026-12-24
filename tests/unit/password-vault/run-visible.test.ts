import { describe, expect, it } from 'vitest'
import { passwordRunForeignHosts, passwordRunVisible } from '../../../packages/core/src/shared/passwordBetaProtocol'

describe('what a run card draws', () => {
  it('shows every character it would not draw as itself as a visible code, in a command', () => {
    expect(passwordRunVisible('ls ⠀# x', 'code')).toEqual({ text: 'ls ‹U+2800›# x', escaped: true })
    expect(passwordRunVisible('cat ￼', 'code').text).toBe('cat ‹U+FFFC›')
    // A Cyrillic а looks like a Latin a.
    expect(passwordRunVisible('bash ./dеploy.sh', 'code')).toEqual({ text: 'bash ./d‹U+0435›ploy.sh', escaped: true })
    expect(passwordRunVisible('echo "密钥：好" && ls ./ノート', 'code')).toEqual({ text: 'echo "密钥：好" && ls ./ノート', escaped: false })
    expect(passwordRunVisible('lsㅤx', 'code').text).toBe('ls‹U+3164›x')
  })
  it('keeps any script in the Agent’s words, and still codes what would be drawn as nothing', () => {
    expect(passwordRunVisible('Проверить ключ — «да»', 'words')).toEqual({ text: 'Проверить ключ — «да»', escaped: false })
    expect(passwordRunVisible('检查　密钥⠀', 'words')).toEqual({ text: '检查　密钥‹U+2800›', escaped: true })
  })
  it('points out URL hosts written with non-ASCII letters, in their ASCII form', () => {
    expect(passwordRunForeignHosts('curl -H "x" https://аpi.openai.com/v1/models')).toEqual([new URL('https://аpi.openai.com').hostname])
    expect(passwordRunForeignHosts('curl https://user@аpi.example.com:8443/a https://api.example.com/b')).toHaveLength(1)
    expect(passwordRunForeignHosts('curl https://api.openai.com/v1/models')).toEqual([])
  })
})
