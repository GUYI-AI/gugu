/** Corner radius of every avatar, as a part of its side. */
export const AVATAR_RADIUS = 0.28
/** How much of a corner eases from the straight edge into the arc (0: a plain rounded corner; 0.6: an iOS icon's). */
const SMOOTHING = 0.6

const number = (value: number) => +value.toFixed(3)
const list = (values: number[]) => values.map(number).join(' ')

/**
 * @@@avatar-shape - the one outline of every avatar: a square of `size` units whose corners ease into their arcs. The CSS
 * mask (`--avatar-shape`, tokens.css), the share poster and the topic badge all take it from here.
 */
export function avatarShapePath(size: number, radius = AVATAR_RADIUS): string {
  const r = radius * size
  const reach = Math.min((1 + SMOOTHING) * r, size / 2)
  const rad = Math.PI / 180
  const arcAngle = 90 * (1 - SMOOTHING)
  const arc = Math.sin((arcAngle / 2) * rad) * r * Math.SQRT2
  const tangent = r * Math.tan(((90 - arcAngle) / 4) * rad)
  const c = tangent * Math.cos(45 * SMOOTHING * rad)
  const d = c * Math.tan(45 * SMOOTHING * rad)
  const b = (reach - arc - c - d) / 3
  const a = 2 * b
  const curve = `a${list([r, r])} 0 0 1 `
  return `M${number(size - reach)} 0c${list([a, 0, a + b, 0, a + b + c, d])}${curve}${list([arc, arc])}c${list([d, c, d, b + c, d, a + b + c])}`
    + `L${list([size, size - reach])}c${list([0, a, 0, a + b, -d, a + b + c])}${curve}${list([-arc, arc])}c${list([-c, d, -(b + c), d, -(a + b + c), d])}`
    + `L${list([reach, size])}c${list([-a, 0, -(a + b), 0, -(a + b + c), -d])}${curve}${list([-arc, -arc])}c${list([-d, -c, -d, -(b + c), -d, -(a + b + c)])}`
    + `L${list([0, reach])}c${list([0, -a, 0, -(a + b), d, -(a + b + c)])}${curve}${list([arc, -arc])}c${list([c, -d, b + c, -d, a + b + c, -d])}Z`
}
