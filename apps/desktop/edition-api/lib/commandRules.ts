export type CommandRule = { pattern:string; decision:'deny'|'ask'; reason:string }

/** The local hook and the settings preview run this exact function. Keep it self-contained.
 * Match a command prefix with literal chunks separated by *, never a user-supplied regular expression. */
export function matchingCommandRule(input:string,rules:readonly CommandRule[]): CommandRule | undefined {
  const command=input.trimStart().replace(/\s+/g,' ')
  let question:CommandRule | undefined
  for (const rule of rules) {
    const pattern=rule.pattern.trim().replace(/\s+/g,' ')
    if (!pattern) continue
    const pieces=pattern.split('*')
    const first=pieces[0]!
    if (!command.startsWith(first)) continue
    let end=first.length
    const boundary=(at:number)=>at===command.length || /[\s;&|<>]/.test(command.charAt(at))
    for (let i=1;i<pieces.length;i++) {
      const piece=pieces[i]!
      let pos=command.indexOf(piece,end)
      if (piece && i===pieces.length-1) {
        while(pos>=0 && !boundary(pos+piece.length)) pos=command.indexOf(piece,pos+1)
      }
      if (pos<0) { end=-1; break }
      end=pos+piece.length
    }
    if (end<0 || (pieces.length===1 && !boundary(end))) continue
    if (rule.decision==='deny') return rule
    question??=rule
  }
  return question
}
