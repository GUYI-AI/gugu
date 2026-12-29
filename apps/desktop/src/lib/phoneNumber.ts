/** Mainland China mobile numbers: 11 digits, typed and read as 138 0013 8000. */
export const isMainlandMobile = (digits: string) => /^1[3-9]\d{9}$/.test(digits)
export const spacedPhone = (digits: string) => [digits.slice(0, 3), digits.slice(3, 7), digits.slice(7, 11)].filter(Boolean).join(' ')
/** Where the caret sits in the spaced form once `count` digits are before it. */
export function caretAfter(spaced: string, count: number): number {
  let at = 0
  for (let seen = 0; at < spaced.length && seen < count; at++) if (spaced[at] !== ' ') seen++
  return at
}
/** What was typed or pasted, as the digits after +86. */
export const phoneDigits = (input: string) => input.replace(/\D/g, '').replace(/^86(?=1\d{10}$)/, '').slice(0, 11)
/** The form Auth takes. */
export const internationalPhone = (digits: string) => `+86${digits}`

/** Auth keeps a phone as 8613800138000, without the plus. `masked` hides the middle four. */
export function displayPhone(stored: string, masked = false): string {
  const digits = stored.replace(/\D/g, '')
  if (!/^86\d{11}$/.test(digits)) return `+${digits}`
  const local = digits.slice(2)
  return `+86 ${masked ? `${local.slice(0, 3)} **** ${local.slice(7)}` : spacedPhone(local)}`
}
