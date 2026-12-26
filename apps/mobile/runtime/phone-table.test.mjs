import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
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
  assert.deepEqual(Object.keys(pieces), ['bars 销售额（元） / 产品 over 月份', 'table 销售额（元） / 产品 over 月份', 'sum 销售额（元）', 'line 销售额（元） over 月份', 'first 销售额（元） over 月份', 'last 销售额（元） over 月份', 'change 销售额（元） over 月份', 'percent 销售额（元） over 月份'])
  assert.match(pieces['table 销售额（元） / 产品 over 月份'], /涨跌.*¥100 → ¥130/s)
})

test('a page\'s own rules for its elements do not reach the pieces', () => {
  const tags = Object.values(tableAnswer(sales, {}).pieces).join('').match(/<(?:div|span|b|table|tr|td|th|svg|text)\b[^>]*>/g)
  assert.ok(tags.length > 20)
  assert.deepEqual(tags.filter((tag) => !tag.includes('style="all:unset;')), [])
  // And the page's card around a piece keeps its distance from its neighbours by the piece's own rule.
  assert.match(tableAnswer(sales, {}).pieces['line 销售额（元） over 月份'], /<div data-table-piece .*<style>:has\(>\[data-table-piece\]\)\{margin-top:14px!important;margin-bottom:14px!important\}<\/style>$/s)
})

test('one question answers with its columns, and a wrong column or one without numbers says so', () => {
  const { answer } = tableAnswer(sales, { value: '销售额（元）', group_by: ['产品', '月份'] })
  assert.deepEqual(answer.groups.map(({ name, sum }) => [name, sum]), [['咖啡豆 / 2026-07', 200], ['咖啡豆 / 2026-08', 150], ['手冲壶 / 2026-08', 130], ['手冲壶 / 2026-07', 100]])
  assert.throws(() => tableAnswer(sales, { value: '利润' }), /No column "利润"\. Columns: 月份 \| 产品 \| 销售额（元）/)
  assert.throws(() => tableAnswer(sales, { value: '产品' }), /has no numbers/)
  // From one product to the next there is no change.
  assert.throws(() => tableAnswer(sales, { value: '销售额（元）', across: '产品' }), /holds no dates.*leave across out/)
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
    '7/1/2026': (m) => `${m}/1/2026`, '1/7/2026': (m) => `1/${m}/2026`, 'Jul \'26': (m) => `${new Date(2026, m - 1).toLocaleDateString('en-US', { month: 'short' })} '26`, '2026/7/31, the last day of each month': (m) => `2026/${m}/${ends[m - 7]}` })) assert.deepEqual({ ...tableAnswer(halves(months(write)), {}).answer, first_rows: 0 }, { ...wrote.answer, first_rows: 0 }, name)
})

test('months without a year keep the order of the table; years are read as years only under such a header', () => {
  const autumn = tableAnswer('月份,产品,销售额\n11月,A,100\n12月,A,120\n1月,A,90\n', { value: '销售额', across: '月份', group_by: ['产品'] })
  assert.deepEqual([autumn.answer.steps, autumn.answer.say], [['11月', '12月', '1月'], ['A −10 (−10.0%)']])
  assert.match(autumn.pieces['table 销售额 / 产品 over 月份'], /11月 → 1月/)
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
  assert.match(pieces['bars 销售额 / 产品 over 日期'], /7月只从 15 日起，没算进涨跌；12月只到 12 日，没算进涨跌/)
  assert.match(pieces['line 销售额 over 日期'], /7月只从 15 日起，没画进来；12月只到 12 日，没画进来/)
  assert.match(tableAnswer(daily([7, 1], 165).replace('日期,产品,销售额', 'Date,Item,Sales'), {}).pieces['line Sales over Date'], /Dec has data only to day 12, so it is not shown/)
  assert.doesNotMatch(pieces['line 销售额 over 日期'], />12月<|>7月</)
  // With a single whole month there is nothing else to compare, and the chart says what it compares.
  const few = tableAnswer(daily([7, 15], 70), { value: '销售额', across: '日期', group_by: ['产品'] })
  assert.deepEqual(few.answer.compared, ['2026-07', '2026-09']); assert.match(few.pieces['line 销售额 over 日期'], /7月只从 15 日起，不是整月/)
})

test('a product without a row in a month has no data there: not zero, not a fall', () => {
  const { answer, pieces } = tableAnswer('月份,产品,销售额\n2026-07,A,100\n2026-08,A,120\n2026-07,B,100\n2026-08,B,\n2026-07,C,50\n2026-08,C,0\n', { value: '销售额', across: '月份', group_by: ['产品'] })
  assert.deepEqual([answer.say, answer.fell, answer.all_falls], [['A +20 (+20.0%)', 'C −50 (−100.0%)', 'B 8月没有数据'], ['C'], -50])
  assert.deepEqual(answer.groups[2], { name: 'B', values: [100, null], sum: 100, first: 100, last: null, change: null, change_percent: null, no_data_in: ['2026-08'] })
  assert.match(pieces['table 销售额 / 产品 over 月份'], /100 → —.*?>—</s)
})

test('a row that adds others up is not counted again; one whose number is not their sum is said', () => {
  const sum = (text) => tableAnswer(text, {}).answer.results.at(-1).total.sum
  assert.equal(sum('产品,销售额\nA,5\nB,7\n合计,12\n'), 12)
  // Its number is not theirs: it is left out and said, in the answer and on the page.
  const wrong = tableAnswer('产品,销售额\nA,5\nB,7\n合计,9\n', {})
  assert.deepEqual([wrong.answer.results[0].total.sum, wrong.answer.results[0].rows_left_out], [12, { count: 1, example: '合计, 9' }])
  assert.match(wrong.pieces['bars 销售额 / 产品'], /有 1 行没算进去，例如“合计, 9”/)
  // By month, by region and overall, whether or not the months read as numbers.
  for (const [july, august] of [['2026-07', '2026-08'], ['202607', '202608']]) assert.equal(sum(`月份,地区,产品,销售额
${july},东,A,5\n${july},东,B,7\n${july},东,小计,12\n${july},西,A,1\n${july},合计,,13\n${august},东,A,0.1\n${august},东,B,0.2\n${august},合计,,0.3\n总计,,,13.3\n`), 13.3)
})

test('a quoted comma in a header does not decide the separator', () => {
  const total = (text) => tableAnswer(text, {}).answer.results[0].total.sum
  assert.equal(total('"Product, name"\tSales\nA\t100\nB\t200\n'), 300)
  assert.equal(total('"Umsatz, netto, EUR";Monat\n100;2026-07\n200;2026-08\n'), 300)
})

test('a file whose cells cannot be told apart is refused, not added up', () => {
  // The quote before 手冲壶 swallows every row after it.
  assert.throws(() => tableAnswer('月份,产品,销售额\n2026-07,咖啡豆,200\n2026-07,"手冲壶,100\n2026-08,咖啡豆,150\n', {}), /never closed/)
  assert.throws(() => tableAnswer('Item,Sales\nA,1,234\nB,900\n', {}), /more cells than the header row: A \| 1 \| 234/)
  assert.throws(() => tableAnswer('Sales 2026\nItem,Sales\nA,5\n', {}), /more cells than the header row/)
  assert.throws(() => tableAnswer('Item,Sales,Note\nA,1,234,\n', {}), /more cells than the header row/)
  // Empty cells at every row's end are how some programs fill up a table.
  assert.equal(tableAnswer('Item,Sales,,\nA,5,,\nB,7,,\n', {}).answer.results[0].total.sum, 12)
})

test('two tables of one name keep their own numbers', async () => {
  const files = { '/p/aaa/sales.csv': 'Item,Sales\nA,1\nB,2\n', '/p/bbb/sales.csv': 'Item,Sales\nA,100\nB,200\n' }
  const tool = phoneTableTool({ execute: async (_id, args) => textPageAnswer({ file_path: args.file_path, sha256: createHash('sha256').update(files[args.file_path]).digest('hex') }, { ...textPage(args), text: files[args.file_path], total: 20 }) })
  const history = await Promise.all(Object.keys(files).map(async (file_path) => ({ role: 'toolResult', ...await tool.execute('c', { file_path }) })))
  const [last, now] = history.map(({ content }) => JSON.parse(content[0].text).put_in_page.find((mark) => mark.startsWith('<!--sum')))
  const message = { role: 'assistant', content: [{ type: 'text', text: `${last} ${now}` }] }
  fillTablePieces({ type: 'message_end', message }, history)
  assert.equal(message.content[0].text, '3 300')
})

test('a product without a row in a compared month: the whole gets no change, and the page says who is missing', () => {
  const { answer, pieces } = tableAnswer('月份,产品,销售额\n2026-07,A,100\n2026-07,B,100\n2026-08,A,120\n', {})
  assert.deepEqual(answer.results[0].total, { sum: 320, first: 200, last: 120, values: [200, 120], no_change_or_trend_because_missing: { names: 1, such_as: [{ name: 'B', no_data_in: ['2026-08'] }] } })
  assert.deepEqual(Object.keys(pieces), ['bars 销售额 / 产品 over 月份', 'table 销售额 / 产品 over 月份', 'sum 销售额', 'line 销售额 over 月份', 'first 销售额 over 月份', 'last 销售额 over 月份', 'change 销售额 over 月份'])
  assert.equal(pieces['change 销售额 over 月份'], '8月没有B的数据，合计不能直接比')
  for (const kind of ['bars 销售额 / 产品', 'line 销售额']) assert.match(pieces[`${kind} over 月份`], />8月没有B的数据，合计不能直接比<\/div>/)
  // However many are missing: two of three in the last month, three of five each in one of the months between, customers who order now and then.
  const months = ['01', '02', '03', '04', '05', '06'], whole = (names, gap) => tableAnswer(`月份,产品,销售额\n${months.flatMap((m, k) => names.filter((_, i) => !gap(i, k)).map((name) => `2026-${m},${name},100\n`)).join('')}`, {})
  for (const [names, gap, lacking] of [['ABC', (i, k) => i < 2 && k === 5, 2], ['ABCDE', (i, k) => i < 3 && k === i + 1, 3], ['ABCDE', (i, k) => (i + k) % 2 === 0, 5]]) {
    const { answer, pieces } = whole([...names], gap), { total, by } = answer.results[0]
    assert.deepEqual([total.change, total.trend, total.no_change_or_trend_because_missing.names], [undefined, undefined, lacking])
    assert.equal(by['产品'].groups.filter((x) => x.trend === 'never fell').length, names.length - lacking)
    if (lacking > 3) assert.equal(pieces['change 销售额 over 月份'], '有 5 个名字中间缺数据，合计不能直接比')
  }
})

test('a number that cannot be read is left out, and both the answer and the page say so', () => {
  const { answer, pieces } = tableAnswer(`产品,销售额\n${Array.from({ length: 10 }, (_, i) => `p${i},10\n`).join('')}J,1.5万\n`, {})
  assert.deepEqual([answer.results[0].total.sum, answer.results[0].rows_left_out], [100, { count: 1, example: 'J, 1.5万' }])
  for (const kind of ['bars', 'table']) assert.match(pieces[`${kind} 销售额 / 产品`], /有 1 行没算进去，例如“J, 1\.5万”/)
  // Text of the table is never markup of the page.
  assert.match(tableAnswer('Item,Sales\nA,1\nB,2\nC,<b>x\n', {}).pieces['bars Sales / Item'], /1 row was not counted, such as “C, &#60;b&#62;x”/)
})

test('months without a year are compared only in an order that can be told', () => {
  const ask = (rows) => tableAnswer(`月份,产品,销售额\n${rows}`, {}).answer
  assert.deepEqual([ask('8月,A,150\n7月,A,100\n').steps, ask('8月,A,150\n7月,A,100\n').results[0].total.change_percent], [['7月', '8月'], 50])
  assert.deepEqual([ask('12月,A,1\n1月,A,2\n').steps, ask('2月,A,1\n1月,A,2\n12月,A,3\n').steps], [['12月', '1月'], ['12月', '1月', '2月']])
  const mixed = ask('7月,A,1\n9月,A,3\n7月,B,1\n8月,B,2\n9月,B,3\n')
  assert.deepEqual([mixed.across, mixed.steps, mixed.results[0].total], [undefined, undefined, { sum: 10 }])
  assert.match(mixed.no_change_or_trend_because[0], /"月份" has no year, and its rows are not in the order of time/)
  assert.ok(!mixed.put_in_page.some((mark) => /<!--(line|change|percent|first|last)/.test(mark)))
  assert.throws(() => tableAnswer('月份,销售额\n7月,1\n9月,3\n8月,2\n', { value: '销售额', across: '月份' }), /leave across out/)
})

test('a number after a month is a year or a day only when the column shows which', () => {
  const ask = (cells) => tableAnswer(`Date,Sales\n${cells.map((cell, i) => `${cell},${i + 1}`).join('\n')}\n`, {}).answer
  assert.match(ask(['Jul 10', 'Jul 11', 'Jul 12', 'Jul 13']).no_change_or_trend_because[0], /a day or a year/)
  assert.deepEqual(ask(['Jul 9', 'Jul 10', 'Jul 11']).steps, ['Jul 9', 'Jul 10', 'Jul 11'])
  assert.deepEqual(ask(['Nov-25', 'Dec-25', 'Jan-26']).steps, ['2025-11', '2025-12', '2026-01'])
  for (const cells of [['3/4/2026', '5/6/2026'], ['1/1/2026', '1/2/2026', '1/3/2026']]) assert.match(ask(cells).no_change_or_trend_because[0], /which number is the day/)
  // A single such note does not make a column one of dates.
  assert.equal(tableAnswer('Item,Note,Sales\nA,Jul 10,1\nB,x,2\n', {}).answer.no_change_or_trend_because, undefined)
})

test('subtotals under the names spreadsheets give them are not counted again', () => {
  const sum = (text) => { const { total, rows_left_out } = tableAnswer(text, {}).answer.results[0]; return [total.sum, rows_left_out] }
  assert.deepEqual(sum('地区,产品,销售额\n东,A,5\n东,B,7\n东 汇总,,12\n西,A,1\n西 汇总,,1\n总计,,13\n'), [13, undefined])
  assert.deepEqual(sum('Region,Item,Sales\nEast,A,5\nEast,B,7\nEast Total,,12\nGrand Total,,12\n'), [12, undefined])
  assert.deepEqual(sum('产品,销售额\nA,5\nB,7\n共计,12\n'), [12, undefined])
  assert.deepEqual(sum('地区,产品,销售额\n东,A,5\n东,B,7\n东 汇总,,20\n'), [12, { count: 1, example: '东 汇总, , 20' }])
  assert.deepEqual(sum('Region,Sales\nEast,10\nTotal East,10\nWest,20\nSubtotal West,20\nGrand Total,30\n'), [30, undefined])
  // What it adds up cannot be told: it is left out and said, a product that is only called that too.
  assert.deepEqual(sum('月份,产品,销售额\n2026-07,A,100\n2026-07,B,80\n7月合计,,180\n2026-08,A,90\n2026-08,B,90\n8月合计,,180\n'), [360, { count: 2, example: '7月合计, , 180' }])
  assert.deepEqual(sum('月份,销售额\n1月,10\n2月,20\n3月,30\nQ1合计,60\n'), [60, { count: 1, example: 'Q1合计, 60' }])
  assert.deepEqual(sum('商品,销售额\n茶,10\n水,20\n饮料小计,30\n饼,30\n零食小计,30\n'), [60, { count: 2, example: '饮料小计, 30' }])
  assert.deepEqual(sum('Item,Sales\nColgate Total,5\nOther,7\n'), [7, { count: 1, example: 'Colgate Total, 5' }])
  assert.throws(() => sum('Region,Sales\nEast Total,12\nWest Total,1\nGrand Total,13\n'), /Every row of this table is named a total/)
})

test('two columns of dates each keep their own marks', () => {
  const text = 'Ordered,Shipped,Item,Sales\n2026-01,2026-02,A,1\n2026-02,2026-01,A,8\n', piece = (across) => tableAnswer(text, { value: 'Sales', across }).pieces
  assert.deepEqual([piece('Ordered')['change Sales over Ordered'], piece('Shipped')['change Sales over Shipped']], ['+7', '−7'])
})

test('columns of the same name each keep their numbers', () => {
  const { answer } = tableAnswer('Item,Sales,Sales\nA,1,10\nB,2,20\n', {})
  assert.deepEqual(answer.results.map(({ value, total }) => [value, total.sum]), [['Sales', 3], ['Sales (3)', 30]])
})

test('dates without a year beyond sixty days say which month is not whole', () => {
  const { answer } = tableAnswer(daily([7, 1], 157, (d) => `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`), {})
  assert.deepEqual([answer.steps, answer.results[0].total.trend], [['7月', '8月', '9月', '10月', '11月', '12月'], 'fell in 9月, 11月'])
  assert.equal(answer.results[0].total.change, -10)
})

test('an answer too long for the model keeps the groups that changed most and counts the rest', () => {
  const rows = []
  for (let day = 1; day <= 60; day++) for (let i = 0; i < 40; i++) rows.push(`${new Date(Date.UTC(2026, 6, day)).toISOString().slice(0, 10)},item ${i},${[1, 2, 3, 4, 5].map((k) => k * 100 + (day === 60 ? i : 0)).join(',')}`)
  const { answer } = tableAnswer(`Date,Item,a,b,c,d,e\n${rows.join('\n')}\n`, {}), { groups, groups_left_out } = answer.results[0].by.Item
  assert.ok(JSON.stringify(answer).length < 32_000)
  assert.deepEqual([groups.length, groups_left_out, groups[0].name, groups[0].values], [8, 32, 'item 39', undefined])
  assert.match(answer.shortened, /say how many groups were left out/)
})

test('a decimal comma is a decimal, and a point in its column marks thousands', () => {
  assert.equal(tableAnswer('Item;Sales\nA;1.234\nB;0,5\n', {}).answer.results[0].total.sum, 1234.5)

  assert.equal(tableAnswer('Item;Sales\nA;1.234,50\nB;0,5\n', {}).answer.results[0].total.sum, 1235)
})

test('across two years the names say which', () => {
  assert.match(tableAnswer('Month,Item,Sales\n2025-12,a,3\n2026-01,a,5\n2026-01,b,1\n', {}).pieces['table Sales / Item over Month'], /Dec 2025 → Jan 2026/)
})

test('amounts below zero, a single month and a table without numbers', () => {
  const loss = tableAnswer('月份,产品,利润（元）\n2026-01,甲,-50\n2026-02,甲,30\n2026-01,乙,-5\n2026-02,乙,20\n', {})
  assert.match(loss.pieces['bars 利润（元） / 产品 over 月份'], /\+¥80 \(\+160\.0%\)/)
  assert.equal(loss.pieces['line 利润（元） over 月份'], undefined)
  assert.equal(loss.pieces['first 利润（元） over 月份'], '−¥55')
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
  for (const piece of ['bars Sales / Item over Month', 'table Sales / Item over Month']) { assert.match(pieces[piece], /12 more/); assert.match(pieces[piece], />i19</); assert.doesNotMatch(pieces[piece], />i11</) }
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
  const { content, details } = await phoneTableTool(read).execute('c', { file_path: 'gugu-file://9f81b312' })
  assert.deepEqual(asked.map(({ file_path, offset }) => [file_path, offset]), [['gugu-file://9f81b312', 0], ['/private/copy.csv', 32768], ['/private/copy.csv', 65536]])
  assert.equal(JSON.parse(content[0].text).results[0].total.sum, 20000)
  assert.deepEqual(details, { tablePieces: { 'sum Sales @81b312': '20,000' } })
  await assert.rejects(phoneTableTool({ execute: async () => { throw Object.assign(new Error('binary'), { code: 'unsupported' }) } }).execute('c', { file_path: 'x' }), { code: 'unsupported' })
  await assert.rejects(phoneTableTool({ execute: async () => ({ details: { preview: true } }) }).execute('c', { file_path: 'x' }), /not a CSV or TSV table/)
})

// What each phone's own runtime shows, keeps and sends on, with a model that calls the tool and then writes the marks.
const link = 'gugu-file://11111111-1111-4111-8111-111111111111', written = page('<!--bars 销售额（元） / 产品 over 月份 @111111-->'), shown = fillTable(written, tableAnswer(sales, {}, '111111').pieces)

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
      if (method === 'communication.invoke') { reads.push([payload.name, payload.args]); return settle({ ok: true, data: { text: sales, sha256: null } }) }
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

test('a sheet that compares things row by row has nothing to add up, and no chart or table is drawn of it', () => {
  const sheet = '项目,云洁 S3,拾光 X1\n价格,2999,3999\n吸力(Pa),12000,18000\n拖地,旋转双拖布,滚筒拖布\n噪音(dB),62,66\n避障,结构光,三目视觉\n用户好评,拖得干净,地毯能过\n'
  const { answer } = tableAnswer(sheet, {})
  assert.deepEqual([answer.put_in_page, answer.results], [[], []])
  assert.match(answer.next, /phone_file_read/)
})
