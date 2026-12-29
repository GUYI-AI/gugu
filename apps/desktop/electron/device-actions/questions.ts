import type { HostCatalog } from '../../shared/host-localization'
import { hostText } from '../../shared/host-localization'
import { hostCopy, hostLocaleStore } from '../foundation/host-locale-store'

type Texts = HostCatalog['deviceQuestions']

/** One text of `deviceQuestions`, in the host's language. */
export const ask = (text: Exclude<keyof Texts, 'contacts'>, values: Readonly<Record<string, string | number>> = {}): string =>
  hostText(hostCopy().deviceQuestions[text], Object.fromEntries(Object.entries(values).map(([name, value]) => [name, String(value)])))

export const askList = (items: readonly string[]): string => items.join(ask('separator'))

/** A detail after a name, or nothing. */
export const inParens = (text: string | undefined): string => (text ? ask('inParens', { text }) : '')

/** A time for the person: "Oct 16, 15:00"; the day alone for a date; with the year when it is not this one. */
export function whenText(iso: string, now: Date): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(iso)
  if (!m) return iso
  const year = Number(m[1])
  const day = new Intl.DateTimeFormat(hostLocaleStore().current(), { month: 'short', day: 'numeric', ...(year === now.getFullYear() ? {} : { year: 'numeric' }) })
    .format(new Date(year, Number(m[2]) - 1, Number(m[3])))
  return m[4] ? ask('dayTime', { day, time: `${m[4]}:${m[5]}` }) : day
}
