/** A PowerShell single-quoted string. PowerShell reads ‘ ’ ‚ ‛ as `'` too, so each of them is doubled like it. */
export function quotePowerShell(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`;
}
