import { describe, expect, it } from 'vitest'
import { passwordRunCodesNotice, passwordRunForeignHosts, passwordRunVisible } from '../../../packages/core/src/shared/passwordBetaProtocol'

describe('what a run card draws', () => {
  it('shows every character it would not draw as itself as a visible code, in a command', () => {
    expect(passwordRunVisible('ls \u2800# x', 'code')).toEqual({ text: 'ls ‹U+2800›# x', codes: ['‹U+2800›'] })
    expect(passwordRunVisible('cat \ufffc', 'code').text).toBe('cat ‹U+FFFC›')
    // A Cyrillic е looks like a Latin e.
    expect(passwordRunVisible('bash ./dеploy.sh', 'code')).toEqual({ text: 'bash ./d‹U+0435›ploy.sh', codes: ['‹U+0435›'] })
    expect(passwordRunVisible('echo "密钥：好" && ls ./ノート', 'code')).toEqual({ text: 'echo "密钥：好" && ls ./ノート', codes: [] })
    expect(passwordRunVisible('ls\u3164x', 'code').text).toBe('ls‹U+3164›x')
  })
  it('keeps any script in words, with its marks, and still codes what would be drawn as nothing', () => {
    for (const words of ['Проверить ключ — «да»', 'कुंजी की जाँच करें', 'ตรวจสอบกุญแจ', 'تحقُّق من المفتاح', 'Kiểm tra khóa'.normalize('NFD')])
      expect(passwordRunVisible(words, 'words')).toEqual({ text: words, codes: [] })
    expect(passwordRunVisible('检查\u3000密钥\u2800', 'words')).toEqual({ text: '检查\u3000密钥‹U+2800›', codes: ['‹U+2800›'] })
    // An entry's name is words too: a newline or a direction override in it is shown, not obeyed.
    expect(passwordRunVisible('Demo\u202eIPA\n', 'words').codes).toEqual(['‹U+202E›', '‹U+000A›'])
  })
  it('codes what would paint over the lines around it: marks stacked past three, ideographic tone marks', () => {
    const stacked = 'ก' + '\u0e38'.repeat(35)
    expect(passwordRunVisible(stacked, 'words')).toEqual({ text: 'ก' + '\u0e38'.repeat(3) + '‹U+0E38›'.repeat(32), codes: ['‹U+0E38›'] })
    expect(passwordRunVisible('echo 字\u302a', 'code')).toEqual({ text: 'echo 字‹U+302A›', codes: ['‹U+302A›'] })
  })
  it('names the codes the card shows: the first three, then how many more', () => {
    const t = (key: string, values: Record<string, string | number>) => `${key} ${JSON.stringify(values)}`
    expect(passwordRunCodesNotice([], t)).toBeNull()
    expect(passwordRunCodesNotice(['‹U+0430›'], t)).toBe('transcript.password.runEscaped {"codes":"‹U+0430›"}')
    expect(passwordRunCodesNotice(['‹U+0430›', '‹U+2800›', '‹U+05D0›', '‹U+05D1›'], t))
      .toBe('transcript.password.runEscapedMore {"codes":"‹U+0430› ‹U+2800› ‹U+05D0›","more":1}')
  })
  it('points out URL hosts written with non-ASCII letters, in their ASCII form', () => {
    expect(passwordRunForeignHosts('curl -H "x" https://аpi.openai.com/v1/models')).toEqual([new URL('https://аpi.openai.com').hostname])
    expect(passwordRunForeignHosts('curl https://user@аpi.example.com:8443/a https://api.example.com/b')).toHaveLength(1)
    expect(passwordRunForeignHosts('curl https://api.openai.com/v1/models')).toEqual([])
  })
})
