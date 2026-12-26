/** The dates of a table's column, whichever way its program writes them, as the steps its sums are compared over. */
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MAX_DAYS = 60
const FORMS = [
  /^(?<y>\d{4})(?:[-/.]|年)(?<m>\d{1,2})(?:(?:[-/.]|月)(?<d>\d{1,2})日?)?月?(?:[T ]+\d.*)?$/, // 2026-07, 2026/7/1 0:00, 2026年7月
  /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})?$/, // 202607, 20260701
  /^(?<m>\d{1,2})月(?:(?<d>\d{1,2})日)?$/,
  /^(?<name>[a-z]{3,9})\.?(?:[ -](?<y>\d{4}))?$/i, // Jul, July 2026
  /^(?<name>[a-z]{3,9})\.?[ -]?'(?<y>\d{2})$/i, // Jul '26
  /^(?<y>\d{4})年$/,
]
const SLASHED = /^(\d{1,2})\/(\d{1,2})\/\d{4}(?: +\d.*)?$/, SHORT = /^([a-z]{3,9})\.?[ -](\d{1,2})$/i
const two = (n) => String(n).padStart(2, '0')
const daysIn = ({ y, m }) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const dayOf = ({ y, m, d }) => `${y}-${two(m)}-${two(d)}`
const monthOf = (name) => MONTHS.findIndex((month) => month.startsWith(name.toLowerCase())) + 1
/** A column of names or notes may hold a date too. */
const mostly = (found, cells) => found.length > cells.length * 0.9
const inside = (n, low, high) => n === undefined || n >= low && n <= high

/** 7/1/2026 or 1/7/2026, by what the whole column shows: a day over 12, or a 1 in every row of a column of months. null when nothing in it tells the day from the month. */
function slashedForm(header, cells) {
  const found = cells.map((cell) => SLASHED.exec(cell)).filter(Boolean), day = (part) => found.some((x) => +x[part] > 12) || /月|month/i.test(header) && found.every((x) => +x[part] === 1)
  if (!mostly(found, cells)) return []
  if (day(1) === day(2)) return null
  return [day(1) ? /^(?<d>\d{1,2})\/(?<m>\d{1,2})\/(?<y>\d{4})(?: +\d.*)?$/ : /^(?<m>\d{1,2})\/(?<d>\d{1,2})\/(?<y>\d{4})(?: +\d.*)?$/]
}

/** Jul-26 is a year when fewer numbers than months follow one another (Nov-25, Dec-25, Jan-26), Jul 1 a day; Jul 10 to Jul 13 may be either: null. */
function shortForm(cells) {
  const found = cells.map((cell) => SHORT.exec(cell)).filter((x) => x && monthOf(x[1]))
  if (!mostly(found, cells)) return []
  const written = [...new Set(found.map((x) => x[2]))], numbers = written.map(Number), months = new Set(found.map((x) => monthOf(x[1])))
  if (written.every((n) => n.length === 2) && numbers.length < months.size && Math.max(...numbers) - Math.min(...numbers) === numbers.length - 1) return [/^(?<name>[a-z]{3,9})\.?[ -](?<y>\d{2})$/i]
  return written.some((n) => n.length === 1) ? [/^(?<name>[a-z]{3,9})\.?[ -](?<d>\d{1,2})$/i] : null
}

function dateOf(cell, forms) {
  const found = forms.map((form) => form.exec(cell)?.groups).find(Boolean)
  if (!found) return null
  const { name, y, m, d } = found, date = { y: y && +y.padStart(4, '20'), m: name ? monthOf(name) : m && +m, d: d && +d }
  return inside(date.y, 1900, 2100) && inside(date.m, 1, 12) && inside(date.d, 1, 31) ? date : null
}

/** Where a month the days cover only in part would look like a leap or a fall, it is left out of what is compared, `from` to `to`, and named. */
function whole(steps, known) {
  const days = [...known].sort((a, b) => dayOf(a) < dayOf(b) ? -1 : 1), first = days[0], last = days.at(-1)
  // A shop closed for a weekend at either end still has its whole month.
  const late = first.d > 3, early = last.d < daysIn(last) - 3, enough = steps.length - late - early > 1
  const partial = [...(late ? [{ step: steps[0], from_day: first.d, compared: !enough }] : []), ...(early ? [{ step: steps.at(-1), to_day: last.d, compared: !enough }] : [])]
  return { from: +(enough && late), to: steps.length - 1 - (enough && early), ...(partial.length ? { partial } : {}) }
}

/** Dates without a year, given one by their order in the table: running on, newest first, or past one December. null in any other order. */
function yearsFor(known) {
  const day = ({ m, d }) => m * 32 + (d ?? 0), seen = [...new Set(known.map(day))], month = (n) => Math.floor(n / 32)
  const runs = (days) => days.every((n, i) => !i || n > days[i - 1] || month(days[i - 1]) === 12 && month(n) === 1) && days.filter((n, i) => n < days[i - 1]).length < 2
  const days = [seen, [...seen].reverse()].find(runs)
  return days ? (date) => date && { ...date, y: day(date) >= days[0] ? 2001 : 2002 } : null
}

/**
 * The column's steps in order, and each row's: by day, or by month when that is all it says or there are over 60 days.
 * null: the column holds no dates. `unsure`: it does, but not in an order that can be told, so nothing is compared over it.
 */
export function timeline(header, cells) {
  const special = [slashedForm(header, cells), shortForm(cells)]
  if (special[0] === null) return { unsure: `"${header}" does not show which number is the day and which the month` }
  if (special[1] === null) return { unsure: `"${header}" does not show whether the number after a month is a day or a year` }
  const forms = [...FORMS, ...special.flat(), ...(/年|year/i.test(header) ? [/^(?<y>\d{4})$/] : [])]
  let dates = cells.map((cell) => dateOf(cell, forms)), known = dates.filter(Boolean)
  if (!mostly(known, cells)) return null
  const yearless = known.every(({ y }) => !y)
  if (!yearless && known.some(({ y }) => !y)) return { unsure: `only some dates in "${header}" have a year` }
  if (yearless) {
    const year = yearsFor(known)
    if (!year) return { unsure: `"${header}" has no year, and its rows are not in the order of time` }
    dates = dates.map(year); known = dates.filter(Boolean)
  }
  // One date a month, always its first day (2026/7/1) or its last: that names the month, not the day.
  const monthly = known.every(({ d }) => d === known[0].d) || known.every((date) => !yearless && date.d === daysIn(date))
  const daily = known.every(({ d }) => d) && !monthly, byDay = daily && new Set(known.map(dayOf)).size <= MAX_DAYS
  const key = (date) => !date.m ? String(date.y) : byDay ? dayOf(date) : `${date.y}-${two(date.m)}`, names = new Map()
  const label = (date, cell) => !yearless ? key(date) : byDay || !date.d ? cell : /月/.test(cell) ? `${date.m}月` : MONTHS[date.m - 1].slice(0, 3).replace(/^./, (c) => c.toUpperCase())
  for (const [i, date] of dates.entries()) if (date && !names.has(key(date))) names.set(key(date), label(date, cells[i]))
  const steps = [...names].sort(([a], [b]) => a < b ? -1 : 1).map(([, name]) => name)
  return { steps, step: dates.map((date) => date && names.get(key(date))), ...(daily && !byDay ? whole(steps, known) : { from: 0, to: steps.length - 1 }) }
}
