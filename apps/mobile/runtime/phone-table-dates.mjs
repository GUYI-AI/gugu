/** The dates of a table's column, whichever way its program writes them, as the steps its sums are compared over. */
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MAX_DAYS = 60
const FORMS = [
  /^(?<y>\d{4})(?:[-/.]|年)(?<m>\d{1,2})(?:(?:[-/.]|月)(?<d>\d{1,2})日?)?月?(?:[T ]+\d.*)?$/, // 2026-07, 2026/7/1 0:00, 2026年7月
  /^(?<y>\d{4})(?<m>\d{2})(?<d>\d{2})?$/, // 202607, 20260701
  /^(?<m>\d{1,2})月(?:(?<d>\d{1,2})日)?$/,
  /^(?<name>[a-z]{3,9})\.?(?:[ -]'?(?<y>\d{2}|\d{4}))?$/i, // Jul, July 2026, Jul-26
  /^(?<y>\d{4})年$/,
]
const SLASHED = /^(\d{1,2})\/(\d{1,2})\/\d{4}(?: +\d.*)?$/
const two = (n) => String(n).padStart(2, '0')
const daysIn = ({ y, m }) => new Date(Date.UTC(y, m, 0)).getUTCDate()
const dayOf = ({ y, m, d }) => y ? `${y}-${two(m)}-${two(d)}` : `${m}/${d}`
const inside = (n, low, high) => n === undefined || n >= low && n <= high

/** 7/1/2026 or 1/7/2026, by what the whole column shows. When nothing tells the day from the month, no date is better than a wrong one. */
function slashedForm(cells) {
  const found = cells.map((cell) => SLASHED.exec(cell)).filter(Boolean), day = (part) => found.some((x) => +x[part] > 12) || found.every((x) => +x[part] === 1)
  if (day(1) === day(2)) return []
  return [day(1) ? /^(?<d>\d{1,2})\/(?<m>\d{1,2})\/(?<y>\d{4})(?: +\d.*)?$/ : /^(?<m>\d{1,2})\/(?<d>\d{1,2})\/(?<y>\d{4})(?: +\d.*)?$/]
}

function dateOf(cell, forms) {
  const found = forms.map((form) => form.exec(cell)?.groups).find(Boolean)
  if (!found) return null
  const { name, y, m, d } = found, date = { y: y && +y.padStart(4, '20'), m: name ? MONTHS.findIndex((month) => month.startsWith(name.toLowerCase())) + 1 : m && +m, d: d && +d }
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

/** The column's steps in order, and each row's: by day, or by month when that is all it says or there are over 60 days. */
export function timeline(header, cells) {
  const forms = [...FORMS, ...slashedForm(cells), ...(/年|year/i.test(header) ? [/^(?<y>\d{4})$/] : [])], dates = cells.map((cell) => dateOf(cell, forms)), known = dates.filter(Boolean)
  if (known.length <= cells.length * 0.9) return null
  // One date a month, always its first day (2026/7/1) or its last: that names the month, not the day.
  const monthly = known.every(({ d }) => d === known[0].d) || known.every((date) => date.y && date.d === daysIn(date))
  const daily = known.every(({ d }) => d) && !monthly, byDay = daily && new Set(known.map(dayOf)).size <= MAX_DAYS
  const label = (date, cell) => !date.m ? String(date.y) : byDay ? date.y ? dayOf(date) : cell : date.y ? `${date.y}-${two(date.m)}` : date.d ? `${date.m}月` : cell
  const step = dates.map((date, i) => date && label(date, cells[i])), steps = [...new Set(step.filter(Boolean))]
  // Months without a year keep the table's order.
  if (!known.every(({ y }) => y)) return { steps, step, from: 0, to: steps.length - 1 }
  steps.sort()
  return { steps, step, ...(daily && !byDay ? whole(steps, known) : { from: 0, to: steps.length - 1 }) }
}
