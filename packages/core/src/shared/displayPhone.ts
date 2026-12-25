/** GoTrue keeps a phone as 8613800138000, without the plus. `masked` is what may be written down: it never returns the
 *  whole number. A mainland number hides its middle four; any other shows its last four at most, never its first four. */
export function displayPhone(stored: string, masked = false): string {
  const digits = stored.replace(/\D/g, '')
  if (!/^86\d{11}$/.test(digits)) return masked ? `+**** ${digits.slice(Math.max(4, digits.length - 4))}` : `+${digits}`
  const local = digits.slice(2)
  return `+86 ${masked ? `${local.slice(0, 3)} **** ${local.slice(7)}` : `${local.slice(0, 3)} ${local.slice(3, 7)} ${local.slice(7)}`}`
}
