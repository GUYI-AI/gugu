import { expect, it } from 'vitest'
import { createWaitPhrasePicker } from './wait-phrases'

it.each([
  ['读取文件里的需求，再画一张图', 'image'],
  ['请绘制一张图', 'image'],
  ['Draw an illustration based on this file', 'image'],
  ['查北京的天气', 'research'],
  ['查一下目录里有什么文件', 'files'],
  ['修复这段代码', 'code'],
  ['运行测试脚本', 'command'],
  ['帮我写封邮件', 'general'],
])('chooses a matching short phrase for %s', (text, kind) => {
  expect(createWaitPhrasePicker(key => key)(text)).toMatch(new RegExp(`^voice\\.call\\.wait\\.${kind}\\.[01]$`))
})

it('avoids the previous phrase per category even across intervening task types', () => {
  const pick = createWaitPhrasePicker(key => key)
  const first = pick('画一张图')
  pick('查北京天气')
  expect(pick('画一幅插画')).not.toBe(first)
  expect(pick('生成图片')).toBe(first)
})
