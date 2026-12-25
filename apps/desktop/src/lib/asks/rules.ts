/** When to ask, as pure functions of the account's record and the calendar. Days are the person's local `YYYY-MM-DD`. */

/** Deliveries opened on this many different days: the person has had something from it more than once. */
export const DELIVERY_DAYS = 3
/** …and the first of those days is at least this long ago. */
export const MIN_SPAN_DAYS = 7

export type StarRecord = { shownAt: number; openedAt?: number }

export function localDay(now: number): string {
  const date = new Date(now)
  const two = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** The same list when today adds nothing: it is counted already, or there are enough. */
export function withDeliveryDay(days: readonly string[], today: string): readonly string[] {
  return days.length >= DELIVERY_DAYS || days.includes(today) ? days : [...days, today]
}

/** Once per account: any record of a shown card ends it. */
export function starDue(star: StarRecord | null, days: readonly string[], today: string): boolean {
  return star === null && days.length >= DELIVERY_DAYS && daysBetween(days[0]!, today) >= MIN_SPAN_DAYS
}

// Both ends read as UTC midnight, so a daylight-saving change between them does not shorten a day.
function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000
}
