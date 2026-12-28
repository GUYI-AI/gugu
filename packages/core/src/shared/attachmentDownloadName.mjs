const encoder = new TextEncoder()
const size = value => encoder.encode(value).length
/** The leading whole characters of `value` that take at most `units` UTF-16 code units and `bytes` of UTF-8. */
function leading(value, units, bytes) {
  let result = '', used = 0
  for (const character of value) {
    used += size(character)
    if (used > bytes || result.length + character.length > units) break
    result += character
  }
  return result
}

/**
 * Portable disk name inside its hash directory; retain readable Unicode and the extension. At most 100 UTF-16 code units,
 * of the 259 Windows allows a whole path, and 200 bytes, of the 255 ext4 allows a name.
 */
export function attachmentDownloadName(value) {
  let name = value.replace(/[\\/\p{Cc}]/gu, '').replace(/[<>:"|?*]/g, '_').replace(/[. ]+$/u, '')
  if (!name) return 'attachment'
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) name = '_' + name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? leading(name.slice(dot), 60, 60) : ''
  const stem = dot > 0 ? name.slice(0, dot) : name
  return (leading(stem, 100 - extension.length, 200 - size(extension)).replace(/[. ]+$/u, '') || 'attachment') + extension
}
