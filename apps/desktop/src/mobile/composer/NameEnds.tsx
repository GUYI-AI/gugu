const TAIL = 8

/** One line that keeps both ends of a name: a phone has no hover, and the end is often what tells two names apart. */
export function NameEnds({ children }: { children: string }) {
  const letters = Array.from(children)
  if (letters.length <= TAIL * 2) return <span className="min-w-0 truncate">{children}</span>
  return <span className="flex min-w-0 whitespace-pre">
    <span className="min-w-0 truncate">{letters.slice(0, -TAIL).join('')}</span>
    <span className="shrink-0">{letters.slice(-TAIL).join('')}</span>
  </span>
}
