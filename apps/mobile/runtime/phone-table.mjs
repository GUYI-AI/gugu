import { drawTable, markOf } from './phone-table-pieces.mjs'
import { timeline } from './phone-table-dates.mjs'

/**
 * `phone_table`: the arithmetic of an attached table, done on the phone. A model that adds up a hundred rows gets some of
 * them wrong, so it is given the finished figures and ready-drawn pieces instead (`phone-table-pieces.mjs`).
 * No Node import: the iPhone runs this file in JavaScriptCore.
 */
const fail = (code, message) => Object.assign(new Error(message), { code })
const MAX_GROUPS = 60
const TOTAL = /^(?:合计|总计|小计|总和|(?:sub|grand )?total)[:：]?$/i

/** Rows of a comma, tab or semicolon separated text, quotes as RFC 4180. */
export function tableRows(text) {
  const src = text.replace(/^\ufeff/, ''), header = src.split(/\r?\n/, 1)[0]
  const separator = [',', '\t', ';'].sort((a, b) => header.split(b).length - header.split(a).length)[0]
  const rows = [[]]
  let cell = '', quoted = false
  const end = () => { rows.at(-1).push(cell.trim()); cell = '' }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (src[i + 1] === '"') { cell += c; i++ }
      else quoted = false
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = '' }
    else if (c === separator) end()
    else if (c === '\n') { end(); rows.push([]) }
    else if (c !== '\r') cell += c
  }
  end()
  if (quoted) throw fail('unsupported', 'A quote in this file is opened and never closed, so its rows cannot be told apart')
  return rows.filter((row) => row.some(Boolean))
}

function number(cell) {
  const s = cell.replace(/^([-−]?[\d.]*),(\d{1,2})$/, (_, whole, part) => `${whole.replaceAll('.', '')}.${part}`).replace(/[\s,¥￥$€£%]/g, '').replace(/^\((.+)\)$/, '-$1').replace('−', '-')
  return s && Number.isFinite(Number(s)) ? Number(s) : null
}
const round = (n, digits = 2) => Number(n.toFixed(digits))
const add = (values) => values.reduce((a, b) => a + b, 0)

/** The table without the rows that add up others of the same month or name, which would count twice. A row is taken for one by its sum, not by its name alone. */
function withoutTotals([columns, ...rows]) {
  const isTotal = (row) => row.some((cell) => TOTAL.test(cell)), others = rows.filter((row) => !isTotal(row))
  if (others.length === rows.length) return [columns, ...rows]
  const dates = columns.map((column, i) => timeline(column, others.map((row) => row[i] ?? '')) !== null)
  const addsUp = (row) => {
    const same = others.filter((other) => row.every((cell, i) => !cell || TOTAL.test(cell) || !dates[i] && number(cell) !== null || cell === other[i]))
    return row.some((cell, i) => !dates[i] && number(cell) !== null && same.length > 0 && round(add(same.map((other) => number(other[i] ?? '') ?? 0))) === round(number(cell)))
  }
  return [columns, ...rows.filter((row) => !isTotal(row) || !addsUp(row))]
}

/** One group's values over the steps, with everything a sentence about them may need. A step it has no rows in is null, never 0. */
function over({ steps, from, to }, values) {
  const known = values.filter((v) => v !== null), sum = round(add(known))
  if (steps.length < 2) return { sum }
  const first = values[from], last = values[to], change = first === null || last === null ? null : round(last - first)
  const gaps = steps.filter((_, i) => values[i] === null), compared = values.slice(from, to + 1)
  return { values: values.map((v) => v === null ? null : round(v)), sum, first: first === null ? null : round(first), last: last === null ? null : round(last), change,
    change_percent: change !== null && first ? round(change / Math.abs(first) * 100, 1) : null,
    ...(gaps.length ? { no_data_in: gaps } : {}), ...(compared.includes(null) ? {} : course(steps.slice(from, to + 1), compared)) }
}

/** Where a group without gaps fell. */
function course(steps, values) {
  const moves = values.slice(1).map((v, i) => round(v - values[i])), fell = steps.slice(1).filter((_, i) => moves[i] < 0), end = steps.at(-1)
  let row = 0
  while (moves.at(-1 - row) < 0) row++
  return { step_changes: moves, ...(row ? { falling_since: { every_step_from: steps.at(-row), to: end, falls_in_a_row: row } } : {}),
    trend: !fell.length ? 'never fell' : moves.length > 1 && fell.length === moves.length ? `fell ${moves.length} times in a row, at every step from ${steps[1]} to ${end}` : `fell in ${fell.join(', ')}` }
}

/** The named column's numbers, added up by group and step. */
function addUp([columns, ...rows], { group_by = [], across, value }) {
  const at = (name) => {
    const i = columns.indexOf(name)
    if (i < 0) throw fail('invalid_args', `No column "${name}". Columns: ${columns.join(' | ')}`)
    return i
  }
  const v = at(value), by = group_by.map(at), cells = across === undefined ? rows.map(() => value) : rows.map((row) => row[at(across)] ?? '')
  const time = across === undefined ? null : timeline(across, cells)
  const { steps, step, from, to } = time ?? { steps: [...new Set(cells)], step: cells, from: 0 }
  const groups = new Map(), total = steps.map(() => null)
  let skipped = 0
  for (const [i, row] of rows.entries()) {
    const n = number(row[v] ?? ''), name = by.map((c) => row[c] ?? '').join(' / '), k = steps.indexOf(step[i])
    if (n === null || k < 0) { skipped++; continue }
    if (!groups.has(name)) groups.set(name, steps.map(() => null))
    for (const values of [groups.get(name), total]) values[k] = (values[k] ?? 0) + n
  }
  if (!groups.size) throw fail('invalid_args', `Column "${value}" has no numbers`)
  if (groups.size > MAX_GROUPS || steps.length > MAX_GROUPS) throw fail('invalid_args', `Too many groups (${groups.size}) or steps (${steps.length}): group by a column with at most ${MAX_GROUPS} different values`)
  return { span: { steps, from, to: to ?? steps.length - 1 }, time, groups, total, skipped }
}

/** What those sums say: each group's course, what rose and what fell, and the whole. */
function totals(table, args) {
  const { span, time, groups, total, skipped } = addUp(table, args), { steps } = span, moving = steps.length > 1
  const rank = (x) => moving ? x.change_percent ?? -Infinity : x.sum
  const all = [...groups].map(([name, values]) => ({ name, ...over(span, values) })).sort((x, y) => rank(y) - rank(x) || 0)
  const moved = (sign) => all.filter((x) => Math.sign(x.change) === sign), rises = round(add(moved(1).map((x) => x.change))), falls = round(add(moved(-1).map((x) => x.change)))
  for (const x of all) if (x.change) x[x.change > 0 ? 'share_of_all_rises' : 'share_of_all_falls'] = `${round(x.change / (x.change > 0 ? rises : falls) * 100, 1)}%`
  return { value: args.value, rows: table.length - 1, ...(skipped ? { rows_without_a_number: skipped } : {}), ...(moving ? { across: args.across, steps, dated: !!time, ...(time?.partial ? { partial: time.partial, compared: [steps[span.from], steps[span.to]] } : {}) } : {}),
    ...(args.group_by?.length ? { group_count: all.length, ...(moving ? { rose: moved(1).map((x) => x.name), fell: moved(-1).map((x) => x.name), all_rises: rises, all_falls: falls } : {}), groups: all } : {}),
    total: over(span, total) }
}

/** With no question given, every one the table can answer: each number column, over time when a column holds dates, by each column of names. */
function everyTotal(table, pieces) {
  const [columns, ...rows] = table, cells = columns.map((_, i) => rows.map((row) => row[i] ?? '')), different = cells.map((c) => new Set(c).size)
  const times = columns.map((c, i) => timeline(c, cells[i])), across = columns.find((_, i) => times[i]?.steps.length > 1)
  const values = columns.filter((_, i) => !times[i] && cells[i].filter((x) => number(x) !== null).length > rows.length / 2)
  const names = columns.filter((c, i) => !times[i] && !values.includes(c) && different[i] > 1 && different[i] <= MAX_GROUPS)
  const grouped = (value, name) => {
    const { group_count, rose, fell, all_rises, all_falls, groups, say } = drawn(totals(table, { value, across, group_by: [name] }), name, pieces)
    return { group_count, rose, fell, all_rises, all_falls, groups, say }
  }
  return { columns, rows: rows.length, first_rows: rows.slice(0, 3),
    results: values.map((value) => ({ value, by: Object.fromEntries(names.map((name) => [name, grouped(value, name)])), total: drawn(totals(table, { value, across }), undefined, pieces).total })),
    ...(across ? { across, steps: times[columns.indexOf(across)].steps } : {}) }
}

/** An answer with its pieces drawn and its changes ready to be quoted. */
function drawn(answer, by, pieces) {
  const { say, ...made } = drawTable(answer, by)
  Object.assign(pieces, made.pieces)
  return say ? { ...answer, say } : answer
}

const NEXT = "For a page, dashboard, report or chart, call guide_read with topic pages before you answer, unless you already have; its charts and table are ready, so write their marks from put_in_page instead of drawing them. Write all of it in the language of the person's own message."

/** What the agent is told about a table, and the pieces its marks stand for. */
export function tableAnswer(text, args) {
  const table = withoutTotals(tableRows(text)), pieces = {}
  if (table.length < 2) throw fail('unsupported', 'No table with a header row in this file')
  // 1,234 without quotes, or a title line above the header: the cells no longer stand under their own names.
  const long = table.find((row) => row.slice(table[0].length).some(Boolean))
  if (long) throw fail('unsupported', `A row has more cells than the header row: ${long.join(' | ').slice(0, 200)}`)
  const answer = args.value === undefined ? everyTotal(table, pieces) : drawn(totals(table, args), args.group_by?.join(' / ') || undefined, pieces)
  return { answer: { ok: true, put_in_page: Object.keys(pieces).map(markOf), ...answer, next: NEXT }, pieces }
}

/** Both phones' tool. `read` is that phone's own phone_file_read, so what may be read is decided in one place. */
export const phoneTableTool = (read) => ({ name: 'phone_table', label: 'Work out a table',
  description: 'Calculate from a table file (CSV, TSV) attached to the message: adds up each group at each step (such as the month), with the change from the first step to the last in amount and percent, the change at every step, and where it fell. Use it for every sum, change, percentage or trend taken from a table, and copy its figures as they are; never work them out yourself. A unit price, a rate or a percentage does not add up: use no sum or total of such a column. no_data_in and partial name what the table lacks: say that, never that it is zero or fell. Its put_in_page lists marks: write one into your page and the app puts the finished chart, table or number there. With file_path alone it works out everything at once: every number column, by each column of names, over time, with the totals. Give value, group_by and across only for a combination, such as region and product together. file_path is the gugu-file:// link of the file. An Excel file cannot be read: ask for it saved as CSV.',
  parameters: { type: 'object', required: ['file_path'], properties: { file_path: { type: 'string' }, group_by: { type: 'array', items: { type: 'string' } }, across: { type: 'string' }, value: { type: 'string' } } },
  execute: async (callId, { file_path, ...args }, signal) => {
    let text = '', page = { file_path, next_offset: 0, eof: false }
    while (!page.eof) {
      page = (await read.execute(callId, { file_path: page.file_path, offset: page.next_offset, limit: 32768 }, signal)).details
      if (typeof page.text !== 'string') throw fail('unsupported', 'This file is not a CSV or TSV table')
      text += page.text
    }
    const { answer, pieces } = tableAnswer(text, args)
    return { content: [{ type: 'text', text: JSON.stringify(answer) }], details: { tablePieces: pieces } }
  },
})

/** A phone's file reading, and the table worked out through it. */
export const phoneReadTools = (read) => [read, phoneTableTool(read)]
