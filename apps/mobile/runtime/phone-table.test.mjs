import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { phoneTableTool, tableAnswer, tableRows } from './phone-table.mjs'
import { fillTable, fillTablePieces } from './phone-table-pieces.mjs'
import { textPage, textPageAnswer } from './phone-file-text.mjs'

const sales = '月份,产品,销售额（元）\n2026-07,手冲壶,100\n2026-08,手冲壶,130\n2026-07,咖啡豆,200\n2026-08,咖啡豆,150\n'
const page = (inside) => `看这里：\n\`\`\`html-render\n<div>${inside}</div>\n\`\`\`\n就这些。`

test('a table comes apart as its file wrote it: quotes, commas and line breaks in a cell, tabs, semicolons', () => {
  assert.deepEqual(tableRows('\ufeffName,Note\r\n"Smith, J.","said ""hi""\nthere"\r\n\r\n'), [['Name', 'Note'], ['Smith, J.', 'said "hi"\nthere']])
  assert.deepEqual(tableRows('a\tb\n1\t2'), [['a', 'b'], ['1', '2']])
  assert.deepEqual(tableRows('a;b\n1;2,5'), [['a', 'b'], ['1', '2,5']])
})

test('with the file alone, every sum, change and share is worked out, and each has its mark', () => {
  const { answer, pieces } = tableAnswer(sales, {}), [{ by, total }] = answer.results, product = by['产品']
  assert.deepEqual(total.values, [300, 280])
  assert.deepEqual([total.change, total.change_percent, total.trend], [-20, -6.7, 'fell in 2026-08'])
  assert.deepEqual([product.rose, product.fell, product.say], [['手冲壶'], ['咖啡豆'], ['手冲壶 +¥30 (+30.0%)', '咖啡豆 −¥50 (−25.0%)']])
  assert.deepEqual(answer.put_in_page, Object.keys(pieces).map((piece) => `<!--${piece}-->`))
  assert.deepEqual(Object.keys(pieces), ['bars 销售额（元） / 产品', 'table 销售额（元） / 产品', 'sum 销售额（元）', 'line 销售额（元）', 'first 销售额（元）', 'last 销售额（元）', 'change 销售额（元）', 'percent 销售额（元）'])
  assert.match(pieces['table 销售额（元） / 产品'], /涨跌.*¥100 → ¥130/s)
})

test('a page\'s own rules for its elements do not reach the pieces', () => {
  const tags = Object.values(tableAnswer(sales, {}).pieces).join('').match(/<(?:div|span|b|table|tr|td|th|svg|text)\b[^>]*>/g)
  assert.ok(tags.length > 20)
  assert.deepEqual(tags.filter((tag) => !tag.includes('style="all:unset;')), [])
  // And the page's card around a piece keeps its distance from its neighbours by the piece's own rule.
  assert.match(tableAnswer(sales, {}).pieces['line 销售额（元）'], /<div data-table-piece .*<style>:has\(>\[data-table-piece\]\)\{margin-top:14px!important;margin-bottom:14px!important\}<\/style>$/s)
})

test('one question answers with its columns, and a wrong column or one without numbers says so', () => {
  const { answer } = tableAnswer(sales, { value: '销售额（元）', group_by: ['产品', '月份'] })
  assert.deepEqual(answer.groups.map(({ name, sum }) => [name, sum]), [['咖啡豆 / 2026-07', 200], ['咖啡豆 / 2026-08', 150], ['手冲壶 / 2026-08', 130], ['手冲壶 / 2026-07', 100]])
  assert.throws(() => tableAnswer(sales, { value: '利润' }), /No column "利润"\. Columns: 月份 \| 产品 \| 销售额（元）/)
  assert.throws(() => tableAnswer(sales, { value: '产品' }), /has no numbers/)
  // Along anything but dates there is no line and no change from first to last.
  assert.deepEqual(Object.keys(tableAnswer(sales, { value: '销售额（元）', across: '产品' }).pieces), ['sum 销售额（元）'])
})

// A rose by half and B fell by half, whichever way the column writes its months and in whatever order the rows come.
const halves = (written, header = '月份') => { const rows = written.flatMap((w, i) => [`${w},A,${100 + i * 10}`, `${w},B,${100 - i * 10}`]); return `${header},产品,销售额\n${[...rows.slice(6), ...rows.slice(0, 6)].join('\n')}\n` }
const months = (write) => [7, 8, 9, 10, 11, 12].map(write), two = (n) => String(n).padStart(2, '0')
const wrote = tableAnswer(halves(months((m) => `2026-${two(m)}`)), {})

test('the change from July to December is the same however the dates are written', () => {
  assert.deepEqual(wrote.answer.steps, ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
  assert.deepEqual(wrote.answer.results[0].by['产品'].say, ['A +50 (+50.0%)', 'B −50 (−50.0%)'])
  const ends = [31, 31, 30, 31, 30, 31]
  for (const [name, write] of Object.entries({ '2026/7': (m) => `2026/${m}`, '2026.7': (m) => `2026.${m}`, '2026年7月': (m) => `2026年${m}月`, 202607: (m) => `2026${two(m)}`, 'Jul 2026': (m) => `${new Date(2026, m - 1).toLocaleDateString('en-US', { month: 'short' })} 2026`,
    '2026/7/1': (m) => `2026/${m}/1`, '2026/7/1 0:00': (m) => `2026/${m}/1 0:00`, '2026-07-01T00:00:00Z': (m) => `2026-${two(m)}-01T00:00:00Z`, '2026年7月1日': (m) => `2026年${m}月1日`, 20260701: (m) => `2026${two(m)}01`,
    '7/1/2026': (m) => `${m}/1/2026`, '1/7/2026': (m) => `1/${m}/2026`, '2026/7/31, the last day of each month': (m) => `2026/${m}/${ends[m - 7]}` })) assert.deepEqual({ ...tableAnswer(halves(months(write)), {}).answer, first_rows: 0 }, { ...wrote.answer, first_rows: 0 }, name)
})

test('months without a year keep the order of the table; years are read as years only under such a header', () => {
  const autumn = tableAnswer('月份,产品,销售额\n11月,A,100\n12月,A,120\n1月,A,90\n', { value: '销售额', across: '月份', group_by: ['产品'] })
  assert.deepEqual([autumn.answer.steps, autumn.answer.say], [['11月', '12月', '1月'], ['A −10 (−10.0%)']])
  assert.match(autumn.pieces['table 销售额 / 产品'], /11月 → 1月/)
  const year = (header) => tableAnswer(`${header},Sales\n2024,5\n2025,8\n`, {}).answer.across
  assert.deepEqual([year('Year'), year('Units')], ['Year', undefined])
  // Neither day nor month can be told apart: no order is claimed.
  assert.equal(tableAnswer('Date,Sales\n3/4/2026,5\n5/6/2026,8\n', {}).answer.across, undefined)
})

const daily = (from, days, write = (d) => d.toISOString().slice(0, 10)) => `日期,产品,销售额\n${Array.from({ length: days }, (_, i) => new Date(Date.UTC(2026, from[0] - 1, from[1] + i))).map((d) => `${write(d)},A,10`).join('\n')}\n`

test('days stay days up to sixty and in their own order, and become months beyond', () => {
  const slashed = (d) => `2026/${d.getUTCMonth() + 1}/${d.getUTCDate()}`, month = tableAnswer(daily([7, 1], 30, slashed), {}).answer
  assert.deepEqual([month.steps.length, month.steps[1], month.steps.at(-1)], [30, '2026-07-02', '2026-07-30'])
  const half = tableAnswer(daily([7, 1], 184, slashed), {}).answer
  assert.deepEqual([half.steps, half.results[0].total.values, half.partial], [['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'], [310, 310, 300, 310, 300, 310], undefined])
  // Weekends and holidays leave a month's last days empty; three of them do not make it half a month.
  assert.deepEqual(tableAnswer(daily([7, 4], 178), {}).answer.results[0].total.trend, 'fell in 2026-09, 2026-11, 2026-12')
})

test('a month the days cover only in part is counted in the sum, left out of the change, and named under the chart', () => {
  const { answer, pieces } = tableAnswer(daily([7, 15], 151), { value: '销售额', across: '日期', group_by: ['产品'] })
  assert.deepEqual([answer.partial, answer.compared], [[{ step: '2026-07', from_day: 15, compared: false }, { step: '2026-12', to_day: 12, compared: false }], ['2026-08', '2026-11']])
  assert.deepEqual([answer.total.sum, answer.say], [1510, ['A −10 (−3.2%)']])
  assert.match(pieces['bars 销售额 / 产品'], /7月只从 15 日起，没算进涨跌；12月只到 12 日，没算进涨跌/)
  assert.match(pieces['line 销售额'], /7月只从 15 日起，没画进来；12月只到 12 日，没画进来/)
  assert.match(tableAnswer(daily([7, 1], 165).replace('日期,产品,销售额', 'Date,Item,Sales'), {}).pieces['line Sales'], /Dec has data only to day 12, so it is not shown/)
  assert.doesNotMatch(pieces['line 销售额'], />12月<|>7月</)
  // With a single whole month there is nothing else to compare, and the chart says what it compares.
  const few = tableAnswer(daily([7, 15], 70), { value: '销售额', across: '日期', group_by: ['产品'] })
  assert.deepEqual(few.answer.compared, ['2026-07', '2026-09']); assert.match(few.pieces['line 销售额'], /7月只从 15 日起，不是整月/)
})

test('a product without a row in a month has no data there: not zero, not a fall', () => {
  const { answer, pieces } = tableAnswer('月份,产品,销售额\n2026-07,A,100\n2026-08,A,120\n2026-07,B,100\n2026-08,B,\n2026-07,C,50\n2026-08,C,0\n', { value: '销售额', across: '月份', group_by: ['产品'] })
  assert.deepEqual([answer.say, answer.fell, answer.all_falls], [['A +20 (+20.0%)', 'C −50 (−100.0%)', 'B 8月没有数据'], ['C'], -50])
  assert.deepEqual(answer.groups[2], { name: 'B', values: [100, null], sum: 100, first: 100, last: null, change: null, change_percent: null, no_data_in: ['2026-08'] })
  assert.match(pieces['table 销售额 / 产品'], /100 → —.*?>—</s)
})

test('a row that adds others up is not counted again; one that only has the name is a row like any other', () => {
  const sum = (text) => tableAnswer(text, {}).answer.results.at(-1).total.sum
  assert.equal(sum('产品,销售额\nA,5\nB,7\n合计,12\n'), 12)
  assert.equal(sum('产品,销售额\nA,5\nB,7\n合计,9\n'), 21)
  // By month, by region and overall, whether or not the months read as numbers.
  for (const [july, august] of [['2026-07', '2026-08'], ['202607', '202608']]) assert.equal(sum(`月份,地区,产品,销售额
${july},东,A,5\n${july},东,B,7\n${july},东,小计,12\n${july},西,A,1\n${july},合计,,13\n${august},东,A,0.1\n${august},东,B,0.2\n${august},合计,,0.3\n总计,,,13.3\n`), 13.3)
})

test('a file whose cells cannot be told apart is refused, not added up', () => {
  // The quote before 手冲壶 swallows every row after it.
  assert.throws(() => tableAnswer('月份,产品,销售额\n2026-07,咖啡豆,200\n2026-07,"手冲壶,100\n2026-08,咖啡豆,150\n', {}), /never closed/)
  assert.throws(() => tableAnswer('Item,Sales\nA,1,234\nB,900\n', {}), /more cells than the header row: A \| 1 \| 234/)
  assert.throws(() => tableAnswer('Sales 2026\nItem,Sales\nA,5\n', {}), /more cells than the header row/)
  // Empty cells at a row's end are how some programs fill up a table.
  assert.equal(tableAnswer('Item,Sales\nA,5,,\nB,7,,\n', {}).answer.results[0].total.sum, 12)
})

test('a decimal comma is a decimal', () => {
  assert.equal(tableAnswer('Item;Sales\nA;1.234,50\nB;0,5\n', {}).answer.results[0].total.sum, 1235)
})

test('across two years the names say which', () => {
  assert.match(tableAnswer('Month,Item,Sales\n2025-12,a,3\n2026-01,a,5\n2026-01,b,1\n', {}).pieces['table Sales / Item'], /Dec 2025 → Jan 2026/)
})

test('amounts below zero, a single month and a table without numbers', () => {
  const loss = tableAnswer('月份,产品,利润（元）\n2026-01,甲,-50\n2026-02,甲,30\n2026-01,乙,-5\n2026-02,乙,20\n', {})
  assert.match(loss.pieces['bars 利润（元） / 产品'], /\+¥80 \(\+160\.0%\)/)
  assert.equal(loss.pieces['line 利润（元）'], undefined)
  assert.equal(loss.pieces['first 利润（元）'], '−¥55')
  const single = tableAnswer('Month,Item,Sales\n2026-01,<b>,3\n2026-01,c,5\n', {})
  assert.match(single.pieces['bars Sales / Item'], /&#60;b&#62;/)
  assert.equal(single.pieces['sum Sales'], '8')
  assert.deepEqual(tableAnswer('名字,城市\n张,沪\n李,京\n', {}).answer.put_in_page, [])
  assert.throws(() => tableAnswer('just a line of text', {}), { code: 'unsupported' })
})

test('of dozens of products the eight that moved most are drawn, and the rest are counted', () => {
  const rows = Array.from({ length: 20 }, (_, i) => `2026-01,i${i},100\n2026-02,i${i},${100 + (i % 2 ? -10 : 10) * i}\n`).join('')
  const { answer, pieces } = tableAnswer(`Month,Item,Sales\n${rows}`, {})
  assert.equal(answer.results[0].by.Item.groups.length, 20)
  for (const piece of ['bars Sales / Item', 'table Sales / Item']) { assert.match(pieces[piece], /12 more/); assert.match(pieces[piece], />i19</); assert.doesNotMatch(pieces[piece], />i11</) }
})

test('a mark is replaced where it stands, in either kind of page block and outside one', () => {
  const pieces = { 'bars S / P': '<b>bars</b>', 'sum S': '¥8' }
  assert.equal(fillTable(page('<!--bars S / P--> <!-- sum S -->'), pieces), page('<b>bars</b> ¥8'))
  assert.equal(fillTable('```html\n<!--sum S-->\n```', pieces), '```html-render\n¥8\n```')
  assert.equal(fillTable('共 <!--sum S-->\n<!--bars S / P-->', pieces), '共 ¥8\n\n```html-render\n<b>bars</b>\n```\n')
  assert.equal(fillTable('$<!--sum S--> (+<!--percent S-->%), +<!--sum N-->', { 'sum S': '$8', 'percent S': '+7.0%', 'sum N': '3' }), '$8 (+7.0%), +3')
  const code = 'Your code:\n```html\n<!-- menu --><p>hi</p>\n```\n```js\n// <b>\n```'
  assert.equal(fillTable(code, pieces), code)
})

test('a mark that names no piece says so in its place, in the language of the reply', () => {
  assert.match(fillTable(page('<!--bars S / Q-->'), {}), /<div data-table-piece [^>]*><span[^>]*>这一块没显示出来，回一句“重做”就好。<\/span>/)
  assert.match(fillTable('```html-render\n<h1>Sales</h1><!--line X-->\n```', {}), />This part didn’t show\. Reply “try again” and I’ll redo it\.</)
})

test('only a finished message of the agent is filled, from every table worked out so far', () => {
  const result = (tablePieces) => ({ role: 'toolResult', content: [], details: { tablePieces } }), history = [result({ 'sum A': '1' }), { role: 'user', content: 'and B?' }, result({ 'sum B': '2' })]
  const message = { role: 'assistant', content: [{ type: 'text', text: '<!--sum A--> <!--sum B-->' }, { type: 'toolCall', id: 'c', name: 'message_send', arguments: { chat_id: 'x', text: '<!--sum B-->' } }] }
  fillTablePieces({ type: 'message_update', message }, history)
  assert.equal(message.content[0].text, '<!--sum A--> <!--sum B-->')
  fillTablePieces({ type: 'message_end', message }, history)
  assert.deepEqual([message.content[0].text, message.content[1].arguments], ['1 2', { chat_id: 'x', text: '2' }])
  const untouched = { role: 'assistant', content: [{ type: 'text', text: '<!--sum A-->' }] }
  fillTablePieces({ type: 'message_end', message: untouched }, [])
  assert.equal(untouched.content[0].text, '<!--sum A-->')
})

test('a long table is read to its end through the phone\'s own reading, and a refusal there is the answer', async () => {
  const long = `Item,Sales\n${'a,1\n'.repeat(20000)}`, asked = []
  const read = { execute: async (_id, args) => { asked.push(args); const p = textPage(args); return textPageAnswer({ file_path: '/private/copy.csv' }, { ...p, text: long.slice(p.offset, p.offset + p.limit), total: long.length }) } }
  const { content, details } = await phoneTableTool(read).execute('c', { file_path: 'gugu-file://x' })
  assert.deepEqual(asked.map(({ file_path, offset }) => [file_path, offset]), [['gugu-file://x', 0], ['/private/copy.csv', 32768], ['/private/copy.csv', 65536]])
  assert.equal(JSON.parse(content[0].text).results[0].total.sum, 20000)
  assert.deepEqual(details, { tablePieces: { 'sum Sales': '20,000' } })
  await assert.rejects(phoneTableTool({ execute: async () => { throw Object.assign(new Error('binary'), { code: 'unsupported' }) } }).execute('c', { file_path: 'x' }), { code: 'unsupported' })
  await assert.rejects(phoneTableTool({ execute: async () => ({ details: { preview: true } }) }).execute('c', { file_path: 'x' }), /not a CSV or TSV table/)
})

// What each phone's own runtime shows, keeps and sends on, with a model that calls the tool and then writes the marks.
const link = 'gugu-file://11111111-1111-4111-8111-111111111111', written = page('<!--bars 销售额（元） / 产品-->'), shown = fillTable(written, tableAnswer(sales, {}).pieces)

test('Android: the page a person sees and the saved conversation hold the finished chart', async (t) => {
  const home = process.env.GUGU_AGENT_HOME = await mkdtemp(join(tmpdir(), 'phone-table-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const { runTurn } = await import('./pi-session.mjs'), asked = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      asked.push(JSON.parse(body).messages)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'one', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
      if (asked.length === 1) { send({ role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'phone_table', arguments: JSON.stringify({ file_path: link }) } }] }); send({}, 'tool_calls') }
      else { send({ role: 'assistant', content: written }); send({}, 'stop') }
      response.end('data: [DONE]\n\n')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const events = [], records = [], sessionId = randomUUID(), contextEpoch = randomUUID()
  const read = { execute: async (_id, args) => textPageAnswer({ file_path: args.file_path }, { ...textPage(args), text: sales, total: sales.length }) }
  const turn = (prompt) => runTurn({ sessionId, contextEpoch, prompt, model: 'one', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'k' },
    { emit: (event) => events.push(event), onRecord: async ({ path }) => { records.push(path) }, extraTools: [phoneTableTool(read)] })
  assert.equal((await turn('看板')).text, shown)
  assert.ok(JSON.stringify(events.filter(({ type }) => type === 'pi_live')).includes(JSON.stringify(shown).slice(1, -1)))
  const saved = await readFile(records[0], 'utf8')
  assert.ok(saved.includes(JSON.stringify(shown).slice(1, -1)) && !saved.includes(JSON.stringify(written).slice(1, -1)))
  // The pieces stay on the phone; and a later turn, read back from the file, can still place them.
  assert.ok(!JSON.stringify(asked[1]).includes('tablePieces'))
  assert.equal((await turn('再来一次')).text, shown)
})

test('iPhone: the same, through its own runtime and its own reading', async () => {
  const kept = [], finished = [], reads = []
  let steps = 0
  Object.assign(globalThis, { __guguMonotonic: () => performance.now(), __guguUUID: randomUUID, __guguDecode() {}, __guguNativeCancel() {}, __guguNativeEvent() {}, __guguNativeProjection() {},
    __guguNativeRequest(id, method, json) {
      const payload = JSON.parse(json), settle = (data) => queueMicrotask(() => globalThis.GuguIOSRuntime.settle(id, JSON.stringify({ ok: true, data })))
      if (method === 'model.complete') return settle({ choices: [steps++ ? { finish_reason: 'stop', message: { content: written } }
        : { finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'phone_table', arguments: JSON.stringify({ file_path: link }) } }] } }] })
      if (method === 'communication.invoke') { reads.push([payload.name, payload.args]); return settle({ ok: true, data: { text: sales, sha256: 's' } }) }
      if (method === 'journal.event' && payload.messages) kept.push(payload.messages)
      if (method === 'turn.finished') finished.push(payload)
      settle({})
    } })
  await import('./ios/agent.mjs')
  globalThis.GuguIOSRuntime.start(JSON.stringify({ context: { sessionId: 't', jobId: 'j' }, prompt: '看板', messages: [], modelId: 'one', systemPrompt: 'p', tools: [], communicationTools: true }))
  while (!finished.length) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(finished[0].text, shown)
  assert.deepEqual(reads, [['phone_file_read', { file_path: link }]])
  assert.equal(kept.at(-1).at(-1).content[0].text, shown)
})
