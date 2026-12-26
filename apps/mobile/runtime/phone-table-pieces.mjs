/**
 * @@@table-pieces - finished pieces of a page, drawn from the worked-out table. The model writes a piece's mark, an HTML
 * comment, where it wants the piece; when its message is complete the app puts the piece there (`fillTablePieces`), so no
 * figure in a chart or table passes through the model. The pieces travel in the tool result's `details`, which Pi keeps with
 * the conversation and never sends to a model: a later turn can still place them.
 */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)
const SIGNS = { USD: '$', CNY: '¥', RMB: '¥', 元: '¥', EUR: '€', GBP: '£' }
const ROWS = 8
const chinese = (s) => /[\u4e00-\u9fff]/.test(s)
const round = (n) => Number(n.toFixed(1))
const tone = (n) => n === null ? '#6f817a' : n < 0 ? '#c45148' : '#16785b'
const sign = (n) => n < 0 ? '−' : n > 0 ? '+' : ''
const percent = (n) => n === null ? '' : `${sign(n)}${Math.abs(n).toFixed(1)}%`

/** 2026-07 or 2026-07-01 as the table's own language writes it, its year only where the steps span more than one; anything else as it stands. */
function stepName(step, zh, years) {
  const [, year, month, day] = /^(\d{4})-(\d\d)(?:-(\d\d))?$/.exec(step) ?? []
  if (!month) return step
  return zh ? `${years ? `${year}年` : ''}${+month}月${day ? `${+day}日` : ''}`
    : new Date(Date.UTC(year, month - 1, day ?? 1)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', ...(day ? { day: 'numeric' } : {}), ...(years ? { year: 'numeric' } : {}) })
}

/** Who has no data in a compared step, which stands where the whole's change would. */
function absent({ total: { no_change_or_trend_because_missing: gaps } }, name, zh) {
  if (!gaps) return ''
  const steps = (x) => x.no_data_in.slice(0, 3).map(name).join(zh ? '、' : ', ') + (x.no_data_in.length > 3 ? '…' : ''), few = gaps.names === gaps.such_as.length
  return zh ? `${few ? gaps.such_as.map((x) => `${steps(x)}没有${x.name}的数据`).join('，') : `有 ${gaps.names} 个名字中间缺数据`}，合计不能直接比`
    : `${few ? gaps.such_as.map((x) => `no data for ${x.name} in ${steps(x)}`).join(', ') : `${gaps.names} names lack data in some steps`}, so the totals cannot be compared`
}

/** What a chart says under it of what its table lacks: a month covered only in part, a name without data, rows that could not be counted. */
function lacks(answer, name, zh, left) {
  const { partial = [], rows_left_out: rows } = answer, gone = absent(answer, name, zh)
  return [...partial.map(({ step, from_day, to_day, compared }) => zh
    ? `${name(step)}只${from_day ? `从 ${from_day} 日起` : `到 ${to_day} 日`}${compared ? '，不是整月' : `，${left}`}`
    : `${name(step)} has data only ${from_day ? `from day ${from_day}` : `to day ${to_day}`}${compared ? '' : `, so it is ${left}`}`),
  ...(gone ? [gone] : []),
  ...(rows ? [zh ? `有 ${rows.count} 行没算进去，例如“${rows.example}”` : `${rows.count} ${rows.count === 1 ? 'row was' : 'rows were'} not counted, such as “${rows.example}”`] : [])].join(zh ? '；' : '; ')
}

/** The rows that moved most, in the order given; what is left out is said in one line. */
function most(groups, size, zh) {
  if (groups.length <= ROWS) return { shown: groups, rest: '' }
  const kept = new Set([...groups].sort((a, b) => Math.abs(size(b)) - Math.abs(size(a))).slice(0, ROWS)), left = groups.length - ROWS
  return { shown: groups.filter((g) => kept.has(g)), rest: zh ? `其余 ${left} 个` : `${left} more` }
}

// Every element begins from nothing: a page's own rule for all its divs would otherwise pad and colour ours too.
const box = (tag, style, html) => `<${tag} style="all:unset;${style}">${html}</${tag}>`
// Whatever holds a piece keeps its distance from what stands above and below, though the page forgot to say so.
const SPACED = '<style>:has(>[data-table-piece]){margin-top:14px!important;margin-bottom:14px!important}</style>'
const piece = (html) => `<div data-table-piece style="all:unset;display:block">${html}</div>${SPACED}`
const bar = (name, words, n, widest) => box('div', 'display:block;margin:12px 0', box('div', 'display:flex;justify-content:space-between;gap:8px;font-size:14px', box('span', '', esc(name)) + box('b', `font-weight:700;color:${tone(n)};white-space:nowrap`, esc(words)))
  + (n === null ? '' : box('div', `display:block;height:10px;margin-top:5px;border-radius:5px;width:${round(Math.abs(n) / widest * 100)}%;background:${tone(n)}`, '')))
const grey = (html) => box('div', 'display:block;margin:12px 0 0;font-size:13px;color:#6f817a', html)
const cell = (html, style = '') => box('td', `display:table-cell;vertical-align:middle;padding:7px 6px 7px 0;border-top:1px solid #e2e9e4;text-align:left;overflow-wrap:anywhere;${style}`, html)
const table = (heads, rows) => box('table', 'display:table;width:100%;border-collapse:collapse;table-layout:fixed;font-size:13px', [heads.map((h) => cell(esc(h), 'color:#6f817a')).join(''), ...rows].map((row) => box('tr', 'display:table-row', row)).join(''))

function line(values, names, plain) {
  const top = Math.max(...values), points = values.map((v, i) => [round(28 + 244 * i / (values.length - 1)), round(72 - 48 * v / top)])
  const text = (x, y, s, more = '') => `<text x="${x}" y="${y}" style="all:unset;text-anchor:middle;font-size:11px;fill:#6f817a${more}">${esc(s)}</text>`
  const every = Math.ceil(points.length * Math.max(...names.map((name) => name.length)) / 32)
  return `<svg viewBox="0 0 300 92" style="all:unset;display:block;width:100%"><path d="M16 72H284" stroke="#e2e9e4"/><polyline points="${points.join(' ')}" fill="none" stroke="#16785b" stroke-width="3"/>${points.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="4" fill="#16785b"/>${i % every ? '' : text(x, 88, names[i])}`).join('')}${[0, points.length - 1].map((i) => text(i ? 268 : 32, points[i][1] - 10, plain(values[i]), ';font-weight:700')).join('')}</svg>`
}

/** How one column's amounts and steps are written: in its language, with its currency. */
function writing(answer) {
  const { value, across, steps = [], compared } = answer
  const currency = SIGNS[/[(（]([^)）]+)[)）]\s*$/.exec(value)?.[1]] ?? '', zh = chinese(value), years = steps[0]?.slice(0, 4) !== steps.at(-1)?.slice(0, 4)
  const digits = (n) => currency + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 }), plain = (n) => n === null ? '—' : (n < 0 ? '−' : '') + digits(n), move = (n) => n === null ? '—' : sign(n) + digits(n)
  const name = (step) => stepName(step, zh, years), from = compared ? steps.indexOf(compared[0]) : 0, to = compared ? steps.indexOf(compared[1]) : steps.length - 1
  const changed = (g) => {
    if (g.change !== null) return `${move(g.change)}${g.change_percent === null ? '' : ` (${percent(g.change_percent)})`}`
    const missing = [from, to].filter((i) => g.values[i] === null).map((i) => name(steps[i])).join(zh ? '、' : ', ')
    return zh ? `${missing}没有数据` : `no data for ${missing}`
  }
  return { zh, plain, move, from, to, gone: esc(absent(answer, name, zh)), names: steps.slice(from, to + 1).map(name), words: across ? changed : (g) => plain(g.sum), size: (g) => across ? g.change : g.sum, note: (left) => { const lacking = lacks(answer, name, zh, left); return lacking && grey(esc(lacking)) } }
}

const markWords = (s) => s.replace(/--+|[<>]/g, ' ')

/** The bars and the small table of one list of groups; `of` is what their marks say. */
function groupPieces({ value, across, groups }, by, { zh, plain, move, names, words, size, note }, of) {
  const { shown, rest } = most(groups, size, zh), widest = Math.max(...shown.map((g) => Math.abs(size(g)))) || 1, left = note(zh ? '没算进涨跌' : 'not compared')
  return {
    [`bars ${of}`]: piece(shown.map((g) => bar(g.name, words(g), size(g), widest)).join('') + (rest && grey(rest)) + left),
    [`table ${of}`]: piece(table(across ? [by, `${names[0]} → ${names.at(-1)}`, zh ? '涨跌' : 'Change'] : [by, value], [...shown.map((g) => cell(esc(g.name)) + (across
      ? cell(`${plain(g.first)} → ${plain(g.last)}`) + cell(`${move(g.change)}<br>${percent(g.change_percent)}`, `color:${tone(g.change)}`) : cell(plain(g.sum)))), ...(rest ? [cell(rest, 'color:#6f817a')] : [])]) + left),
  }
}

/** Every piece one answer of `phone_table` offers, by what its mark says, and its changes written out to be quoted. */
export function drawTable(answer, by, file) {
  const { value, across, groups, total } = answer, written = writing(answer), { zh, plain, move, from, to, gone, names, words, note } = written
  const subject = markWords(value), mine = `${across ? ` over ${markWords(across)}` : ''}${file ? ` @${file}` : ''}`, pieces = groups ? groupPieces(answer, by, written, `${subject} / ${markWords(by)}${mine}`) : {}
  pieces[`sum ${subject}${file ? ` @${file}` : ''}`] = plain(total.sum)
  const dates = `${subject}${mine}`
  if (total.values) {
    const course = total.values.slice(from, to + 1)
    if (!course.includes(null) && Math.min(...course) >= 0 && Math.max(...course) > 0) pieces[`line ${dates}`] = piece(line(course, names, plain) + note(zh ? '没画进来' : 'not shown'))
  }
  if (total.first !== undefined) Object.assign(pieces, { [`first ${dates}`]: plain(total.first), [`last ${dates}`]: plain(total.last) })
  if (gone) pieces[`change ${dates}`] = gone
  else if (total.values) Object.assign(pieces, { [`change ${dates}`]: move(total.change), [`percent ${dates}`]: percent(total.change_percent) })
  return { pieces, say: across && groups ? groups.map((g) => `${g.name} ${words(g)}`) : undefined }
}

export const markOf = (piece) => `<!--${piece}-->`
const MARK = /([+−$¥€£-]*)<!--\s*((bars|table|line|sum|first|last|change|percent)\s[^>]*?)\s*-->(%?)/g
const FENCE = /(```html(?:-render)?[^\S\n]*\n[\s\S]*?(?:\n```(?!\S)|$))/

/** The text with every mark replaced. A mark that names no piece says so in its place: a chart never goes missing in silence. */
export function fillTable(text, pieces) {
  const lost = chinese(text) ? '这一块没显示出来，回一句“重做”就好。' : 'This part didn’t show. Reply “try again” and I’ll redo it.'
  return text.split(FENCE).map((part, i) => {
    const inPage = i % 2 === 1
    // A page holding one of our marks is a page to show, whichever way the model opened its block.
    const shown = inPage && part.search(MARK) >= 0 ? part.replace(/^```html(?:-render)?/, '```html-render') : part
    return shown.replace(MARK, (_, before, mark, kind, after) => {
      const drawing = /^(bars|table|line)$/.test(kind), said = box('span', 'font-size:13px;color:#6f817a', lost), found = pieces[mark]
      if (!found) return before + (!inPage ? lost : drawing ? piece(said) : said) + after
      if (drawing) return before + (inPage ? found : `\n\`\`\`html-render\n${found}\n\`\`\`\n`) + after
      // The number brings its own sign, currency and percent: one the model wrote around the mark would stand twice.
      return (/^[+−$¥€£]/.test(found) ? '' : before) + found + (found.endsWith('%') ? '' : after)
    })
  }).join('')
}

/** On a complete message, before it is kept, shown or acted on: Pi keeps the same object it announces, so changing it here changes all three. */
export function fillTablePieces(event, messages) {
  if (event.type !== 'message_end' || event.message.role !== 'assistant') return
  const pieces = Object.assign({}, ...messages.map((message) => message.role === 'toolResult' ? message.details?.tablePieces : undefined))
  if (!Object.keys(pieces).length) return
  for (const block of event.message.content) {
    if (block.type === 'text') block.text = fillTable(block.text, pieces)
    else if (block.type === 'toolCall' && typeof block.arguments?.text === 'string') block.arguments.text = fillTable(block.arguments.text, pieces)
  }
}
