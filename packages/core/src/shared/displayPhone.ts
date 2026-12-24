/** GoTrue keeps a phone as 8613800138000, without the plus. `masked` hides the middle four. */
export function displayPhone(stored: string, masked = false): string {
  const digits = stored.replace(/\D/g, '')
  if (!/^86\d{11}$/.test(digits)) return `+${digits}`
  const local = digits.slice(2)
  return `+86 ${masked ? `${local.slice(0, 3)} **** ${local.slice(7)}` : `${local.slice(0, 3)} ${local.slice(3, 7)} ${local.slice(7)}`}`
}
