/** One step of a sign-in form sliding in for the next. */
export function stepMotion(reduceMotion: boolean, enterFrom: number) {
  return { initial: reduceMotion ? false as const : { opacity: 0, x: enterFrom }, animate: { opacity: 1, x: 0 },
    transition: reduceMotion ? { duration: 0 } : { duration: 0.15, ease: 'easeOut' as const } }
}
