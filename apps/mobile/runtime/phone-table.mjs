import { drawTable, markOf } from './phone-table-pieces.mjs'
import { timeline } from './phone-table-dates.mjs'

/**
 * `phone_table`: the arithmetic of an attached table, done on the phone. A model that adds up a hundred rows gets some of
 * them wrong, so it is given the finished figures and ready-drawn pieces instead (`phone-table-pieces.mjs`).
 * No Node import: the iPhone runs this file in JavaScriptCore.
 */
const fail = (code, message) => Object.assign(new Error(message), { code })
const MAX_GROUPS = 60, MAX_ANSWER = 30_000, MOST = 8
const TOTAL = /(?:合计|总计|小计|总和|汇总|共计|(?:\b(?:sub|grand)[- ]?|\b)totals?)\s*[:：]?$|^(?:(?:sub|grand)[- ]?)?totals?\s+(?:of\s+)?/i

/** Rows of a comma, tab or semicolon separated text, quotes as RFC 4180. */
export function tableRows(text) {
  // The separator is counted outside quoted cells: a header cell may hold a comma of its own.
  const src = text.replace(/^\ufeff/, ''), header = src.replace(/(^|[,;\t\n]) *"(?:[^"]|"")*"/g, '$1').split(/\r?\n/, 1)[0]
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

/** A column's cells as numbers, null for one that is not surely one. A decimal comma anywhere in it makes every point a thousands mark. */
function numbers(cells) {
  const bare = cells.map((cell) => cell.replace(/[\s¥￥$€£%]/g, '').replace('−', '-').replace(/^\((.+)\)$/, '-$1')), comma = bare.some((cell) => /^[-+]?[\d.]*,\d{1,2}$/.test(cell))
  const form = comma ? /^[-+]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,(?!\d{3}$)\d+)?$/ : /^[-+]?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?(?:e[-+]?\d+)?$/i
  return bare.map((cell) => !/^\D{0,2}\d/.test(cell) || !form.test(cell) ? null : Number(comma ? cell.replaceAll('.', '').replace(',', '.') : cell.replaceAll(',', '')))
}
const round = (n, digits = 2) => Number(n.toFixed(digits))
const add = (values) => values.reduce((a, b) => a + b, 0)
const column = (rows, i) => rows.map((row) => row[i] ?? '')

/**
 * The table's columns read once, without the rows named as a total of others, which would count twice.
 * One whose number is not the sum of rows it names is in `odd`: nobody can tell what it adds up, so it is said.
 */
function readTable([head, ...all]) {
  const columns = head.map((name, i) => !name ? `column ${i + 1}` : head.indexOf(name) < i ? `${name} (${i + 1})` : name)
  const of = (cell) => cell.replace(TOTAL, '').trim(), marked = all.map((row) => row.some((cell) => TOTAL.test(cell)))
  if (!marked.includes(false)) throw fail('unsupported', 'Every row of this table is named a total, so nothing can be added up without counting it twice')
  const rows = all.filter((_, r) => !marked[r]), times = columns.map((name, i) => timeline(name, column(rows, i))), values = columns.map((_, i) => times[i] ? all.map(() => null) : numbers(column(all, i)))
  const addsUp = (row, r) => values.some((column, i) => column[r] !== null && round(add(all.map((other, o) => {
    const inIt = !marked[o] && row.every((cell, c) => !cell || values[c][r] !== null || (TOTAL.test(cell) ? !of(cell) || of(cell) === other[c] : cell === other[c]))
    return inIt ? values[i][o] ?? 0 : 0
  }))) === round(column[r]))
  const odd = all.filter((row, r) => marked[r] && !addsUp(row, r)), kept = values.map((column) => column.filter((_, r) => !marked[r]))
  // Words are the exception in a column of figures. A sheet comparing things row by row mixes both: nothing there adds up.
  const isValue = columns.map((_, i) => kept[i].filter((n) => n !== null).length > rows.length / 2 && column(rows, i).filter((cell, r) => cell && kept[i][r] === null).length <= rows.length / 3)
  return { columns, rows, odd, times, values: kept, isValue, isName: columns.map((_, i) => !times[i]?.steps && !isValue[i] && new Set(column(rows, i)).size > 1 && new Set(column(rows, i)).size <= MAX_GROUPS) }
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
function addUp(table, { group_by = [], across, value }) {
  const at = (name) => {
    const i = table.columns.indexOf(name)
    if (i < 0) throw fail('invalid_args', `No column "${name}". Columns: ${table.columns.join(' | ')}`)
    return i
  }
  const v = at(value), by = group_by.map(at), time = across === undefined ? null : table.times[at(across)]
  if (across !== undefined && !time?.steps) throw fail('invalid_args', `${time?.unsure ?? `"${across}" holds no dates`}, so nothing can be compared over it: leave across out, and say why there is no change or trend`)
  const { steps, step, from, to } = time ?? { steps: [value], from: 0, to: 0 }, groups = new Map(), total = steps.map(() => null), left = []
  for (const [i, row] of table.rows.entries()) {
    const n = table.values[v][i] ?? null, name = by.map((c) => row[c] ?? '').join(' / '), k = time ? steps.indexOf(step[i]) : 0
    if (n === null || k < 0) { left.push(row); continue }
    if (!groups.has(name)) groups.set(name, steps.map(() => null))
    for (const values of [groups.get(name), total]) values[k] = (values[k] ?? 0) + n
  }
  if (!groups.size) throw fail('invalid_args', `Column "${value}" has no numbers`)
  if (groups.size > MAX_GROUPS || steps.length > MAX_GROUPS) throw fail('invalid_args', `Too many groups (${groups.size}) or steps (${steps.length}): group by a column with at most ${MAX_GROUPS} different values`)
  return { span: { steps, from, to }, time, groups, total, left: [...left, ...table.odd] }
}

/** The names without data in a step that is compared: the whole would seem to fall, or rise, by all they had. */
function missing(table, args) {
  if (args.across === undefined) return []
  return table.columns.filter((_, i) => table.isName[i]).flatMap((column) => {
    const { span: { steps, from, to }, groups } = addUp(table, { ...args, group_by: [column] })
    return [...groups].map(([name, values]) => ({ name, no_data_in: steps.filter((_, k) => k >= from && k <= to && values[k] === null) })).filter((x) => x.no_data_in.length)
  })
}

/** What those sums say: each group's course, what rose and what fell, and the whole. */
function totals(table, args) {
  const { span, time, groups, total, left } = addUp(table, args), { steps } = span, moving = steps.length > 1, gaps = missing(table, args)
  const rank = (x) => moving ? x.change_percent ?? -Infinity : x.sum
  const all = [...groups].map(([name, values]) => ({ name, ...over(span, values) })).sort((x, y) => rank(y) - rank(x) || 0)
  const moved = (sign) => all.filter((x) => Math.sign(x.change) === sign), rises = round(add(moved(1).map((x) => x.change))), falls = round(add(moved(-1).map((x) => x.change)))
  for (const x of all) if (x.change) x[x.change > 0 ? 'share_of_all_rises' : 'share_of_all_falls'] = `${round(x.change / (x.change > 0 ? rises : falls) * 100, 1)}%`
  const { sum, first, last, ...course } = over(span, total)
  return { value: args.value, rows: table.rows.length, ...(left.length ? { rows_left_out: { count: left.length, example: (left.find((row) => row[table.columns.indexOf(args.value)]) ?? left[0]).join(', ').slice(0, 80) } } : {}),
    ...(moving ? { across: args.across, steps, ...(time.partial ? { partial: time.partial, compared: [steps[span.from], steps[span.to]] } : {}) } : {}),
    ...(args.group_by?.length ? { group_count: all.length, ...(moving ? { rose: moved(1).map((x) => x.name), fell: moved(-1).map((x) => x.name), all_rises: rises, all_falls: falls } : {}), groups: all } : {}),
    total: { sum, ...(moving ? { first, last, ...(gaps.length ? { values: course.values, no_change_or_trend_because_missing: { names: gaps.length, such_as: gaps.slice(0, 3) } } : course) } : {}) } }
}

/** With no question given, every one the table can answer: each number column, over time when a column holds dates, by each column of names. */
function everyTotal(table, pieces, file) {
  const { columns, rows, times } = table, named = (flags) => columns.filter((_, i) => flags[i]), across = columns.find((_, i) => times[i]?.steps?.length > 1), unsure = times.map((time) => time?.unsure).filter(Boolean)
  const grouped = (value, name) => {
    const { group_count, rose, fell, all_rises, all_falls, groups, say } = drawn(totals(table, { value, across, group_by: [name] }), name, pieces, file)
    return { group_count, rose, fell, all_rises, all_falls, groups, say }
  }
  return { columns, rows: rows.length, first_rows: rows.slice(0, 3), ...(across ? { across, steps: times[columns.indexOf(across)].steps } : unsure.length ? { no_change_or_trend_because: unsure } : {}),
    results: named(table.isValue).map((value) => {
      const by = Object.fromEntries(named(table.isName).map((name) => [name, grouped(value, name)])), { total, rows_left_out } = drawn(totals(table, { value, across }), undefined, pieces, file)
      return { value, ...(rows_left_out ? { rows_left_out } : {}), by, total }
    }) }
}

/** An answer with its pieces drawn and its changes ready to be quoted. */
function drawn(answer, by, pieces, file) {
  const { say, ...made } = drawTable(answer, by, file)
  Object.assign(pieces, made.pieces)
  return say ? { ...answer, say } : answer
}

/** An answer too long for the model keeps, of each list of groups, those that moved most, without their value at every step. */
function shortened(answer) {
  const short = ({ groups, say: _say, rose: _rose, fell: _fell, ...result }) => {
    const size = (x) => Math.abs(x.change === undefined ? x.sum : x.change ?? 0), kept = new Set([...groups].sort((a, b) => size(b) - size(a)).slice(0, MOST))
    return { ...result, groups: groups.filter((x) => kept.has(x)).map(({ name, sum, first, last, change, change_percent }) => ({ name, sum, first, last, change, change_percent })), groups_left_out: groups.length - kept.size }
  }
  const { results, groups } = answer, brief = groups ? short(answer)
    : { ...answer, results: results.map((result) => ({ ...result, by: Object.fromEntries(Object.entries(result.by).map(([name, one]) => [name, short(one)])) })) }
  if (JSON.stringify(brief).length > MAX_ANSWER) throw fail('invalid_args', `Too much for one answer: ask with value and group_by. Columns: ${answer.columns?.join(' | ').slice(0, 2000)}`)
  return { ...brief, shortened: 'Only the groups that changed most, without their value at every step. For one column alone ask with value, group_by and across; say how many groups were left out.' }
}

const NEXT = "For a page, dashboard, report or chart, call guide_read with topic pages before you answer, unless you already have; its charts and table are ready, so write their marks from put_in_page instead of drawing them. Write all of it in the language of the person's own message."

/** What the agent is told about a table, and the pieces its marks stand for. `file` tells its marks from another table's. */
export function tableAnswer(text, args, file) {
  const raw = tableRows(text), pieces = {}
  if (raw.length < 2) throw fail('unsupported', 'No table with a header row in this file')
  // 1,234 without quotes, or a title line above the header: the cells no longer stand under their own names.
  const long = raw.find((row) => row.length > raw[0].length)
  if (long) throw fail('unsupported', `A row has more cells than the header row: ${long.join(' | ').slice(0, 200)}`)
  const table = readTable(raw), full = args.value === undefined ? everyTotal(table, pieces, file) : drawn(totals(table, args), args.group_by?.join(' / ') || undefined, pieces, file)
  const told = (answer) => ({ ok: true, put_in_page: Object.keys(pieces).map(markOf), ...answer, next: Object.keys(pieces).length ? NEXT : 'No column of this table holds figures to add up: read it with phone_file_read.' })
  return { answer: told(JSON.stringify(full).length > MAX_ANSWER ? shortened(full) : full), pieces }
}

/** Both phones' tool. `read` is that phone's own phone_file_read, so what may be read is decided in one place. */
export const phoneTableTool = (read) => ({ name: 'phone_table', label: 'Work out a table',
  description: 'Calculate from a table file (CSV, TSV) attached to the message: adds up each group at each step (such as the month), with the change from the first step to the last in amount and percent, the change at every step, and where it fell. Use it for every sum, change, percentage or trend taken from a table, and copy its figures as they are; never work them out yourself. A unit price, a rate or a percentage does not add up: use no sum or total of such a column. no_data_in and partial name what the table lacks: say that, never that it is zero or fell. rows_left_out are rows that could not be counted: say how many and give the example. Where a no_change_or_trend_because names a reason, give the sums, say the reason, and claim no change, order or trend of the total, nor work one out. Its put_in_page lists marks: write one into your page and the app puts the finished chart, table or number there. With file_path alone it works out everything at once: every number column, by each column of names, over time, with the totals. Give value, group_by and across (a column of dates) only for a combination, such as region and product together. file_path is the gugu-file:// link of the file. An Excel file cannot be read: ask for it saved as CSV.',
  parameters: { type: 'object', required: ['file_path'], properties: { file_path: { type: 'string' }, group_by: { type: 'array', items: { type: 'string' } }, across: { type: 'string' }, value: { type: 'string' } } },
  execute: async (callId, { file_path, ...args }, signal) => {
    let text = '', page = { file_path, next_offset: 0, eof: false }
    while (!page.eof) {
      page = (await read.execute(callId, { file_path: page.file_path, offset: page.next_offset, limit: 32768 }, signal)).details
      if (typeof page.text !== 'string') throw fail('unsupported', 'This file is not a CSV or TSV table')
      text += page.text
    }
    // Marks are told apart by what the file holds: files of one name are many. Without a hash it is a chat's text document, named by its own link.
    const { answer, pieces } = tableAnswer(text, args, page.sha256?.slice(0, 12) ?? file_path.replace(/[^\da-z]/gi, '').slice(-6))
    return { content: [{ type: 'text', text: JSON.stringify(answer) }], details: { tablePieces: pieces } }
  },
})

/** A phone's file reading, and the table worked out through it. */
export const phoneReadTools = (read) => [read, phoneTableTool(read)]
