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
 * What a name in `folder` may take: most Windows programs open no path past 259 UTF-16 code units, separator included,
 * so a deep folder leaves a shorter name.
 */
export const nameRoom = folder => process.platform === 'win32' ? Math.min(100, 258 - folder.length) : 100

/**
 * Portable disk name inside its folder; retain readable Unicode and the extension. At most `room` UTF-16 code units
 * (`nameRoom`; a stem keeps at least 8) and 200 bytes, of the 255 ext4 allows a name.
 */
export function attachmentDownloadName(value, room = 100) {
  let name = value.replace(/[\\/\p{Cc}]/gu, '').replace(/[<>:"|?*]/g, '_').replace(/[. ]+$/u, '')
  if (!name) return 'attachment'
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) name = '_' + name
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? leading(name.slice(dot), 60, 60) : ''
  const stem = dot > 0 ? name.slice(0, dot) : name
  const units = Math.max(8, room - extension.length), bytes = 200 - size(extension)
  return (leading(stem, units, bytes).replace(/[. ]+$/u, '') || leading('attachment', units, bytes)) + extension
}
