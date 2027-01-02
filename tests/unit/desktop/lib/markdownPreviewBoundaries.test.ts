import { expect, it } from 'vitest'
import { markdownPlainText } from '../../../../apps/desktop/src/lib/markdownPlainText'

it('replaces numeric references beyond Unicode without throwing', () => {
  expect(markdownPlainText('before &#1114112; &#xFFFFFF; after')).toBe('before � � after')
})

it('replaces NUL numeric references with the replacement character', () => {
  expect(markdownPlainText('a&#0;b &#x0;')).toBe('a�b �')
})

it('replaces numeric surrogate references and keeps supplementary characters', () => {
  expect(markdownPlainText('&#55296; &#xDFFF; &#128512;')).toBe('� � 😀')
})

it('preserves private-use text even when escapes need placeholders', () => {
  expect(markdownPlainText('\uE0000\uE000 **bold**')).toBe('\uE0000\uE000 bold')
  expect(markdownPlainText('\uE0000\uE000 \\*x\\*')).toBe('\uE0000\uE000 *x*')
})

it('excludes fenced code with CR-only line endings', () => {
  expect(markdownPlainText('before\r'+String.fromCharCode(96).repeat(3)+'\rhidden\r'+String.fromCharCode(96).repeat(3)+'\rafter')).toBe('before after')
})

it('shows autolink text without Markdown angle brackets', () => {
  expect(markdownPlainText('<https://example.test/a> <a@example.test>')).toBe('https://example.test/a a@example.test')
  expect(markdownPlainText('\\<literal\\>')).toBe('<literal>')
})

it('keeps following words when a link title contains parentheses', () => {
  expect(markdownPlainText('[label](https://example.test "title (") tail')).toBe('label tail')
  expect(markdownPlainText('[label](https://example.test "title )") tail')).toBe('label tail')
  expect(markdownPlainText('[label](https://example.test/a(b)) tail')).toBe('label tail')
})

it('does not leak a truncated image destination from a bounded sidebar preview', () => {
  const preview = markdownPlainText('Status ![diagram](/synthetic/private/nested(diagram')
  expect(preview).toBe('Status')
  expect(preview).not.toContain('/synthetic/private')
})

it('shows an inline equation as text, not Markdown delimiters', () => {
  expect(markdownPlainText('![diagram](/synthetic/private/diagram.png) $A=(0,0)$')).toBe('A=(0,0)')
  expect(markdownPlainText('prices $5 and $12')).toBe('prices $5 and $12')
  expect(markdownPlainText('literal \\$A=(0,0)\\$')).toBe('literal $A=(0,0)$')
})

it('drops only an unclosed destination, keeping later words and links', () => {
  expect(markdownPlainText('[label](https://example.test/unfinished tail')).toBe('label tail')
  expect(markdownPlainText('[label](https://example.test/a(b\n\nThen [next](https://example.test/next) and words')).toBe('label Then next and words')
  expect(markdownPlainText('[label](\nNext paragraph')).toBe('label Next paragraph')
  expect(markdownPlainText('![alt](<https://example.test/a b> after')).toBe('after')
})

it('keeps the pipes of an operator and of inline code, and drops a table’s', () => {
  expect(markdownPlainText('|x| = 1')).toBe('|x| = 1')
  expect(markdownPlainText('|x| + |y|\n\nif a || b')).toBe('|x| + |y| if a || b')
  expect(markdownPlainText('| 写法 | 含义 |\n|---|---|\n| `a|b` | 或 |')).toBe('写法 含义 `a|b` 或')
  expect(markdownPlainText('a | b\n--|--\n1 | 2\n\n|x| = 1')).toBe('a b 1 2 |x| = 1')
})

it('reads the rows of a cut table that lost its delimiter line', () => {
  expect(markdownPlainText('727 |\n| West | 22.3% |\n| East | 1 |')).toBe('727 West 22.3% East 1')
})

it('shows the words of an html-render page, never its markup, also when the preview cut it', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const page = '<style>p{color:red}</style><p>Ship *now*?</p><button onclick="if (a > 1) gugu.reply(\'yes\')">Yes &amp; go</button><script>run()</script>'
  expect(markdownPlainText(`before\n${fence}html-render height=80\n${page}\n${fence}\nafter`)).toBe('before Ship *now*? Yes & go after')
  expect(markdownPlainText(`${fence}html-render\n<p>Ship now?</p><button onclick="gugu.reply('a`)).toBe('Ship now?')
  expect(markdownPlainText(`${fence}html-render\n<svg viewBox="0 0 1 1"></svg>\n${fence}`, { chartLabel: '[Chart]' })).toBe('[Chart]')
})

it('reads a page whose lines a delivered quote joined into one', () => {
  const fence = String.fromCharCode(96).repeat(3)
  expect(markdownPlainText(`${fence}html-render <p>Ship now?</p><button onclick="gugu.reply('a…`)).toBe('Ship now?')
  expect(markdownPlainText(`${fence}html-render height=80 <b>Done</b> ${fence} see above`)).toBe('Done see above')
})
