/**
 * Admission may return just the public sentence (without the PostgREST hint). IPC and persisted
 * uploads can also keep only a string. Match the resource, two quantities and a plain action.
 * Never forward arbitrary provider text, a URL, DETAIL, SQL or a list of device identifiers.
 */
const SUBJECT = /^(?:团队)?(?:智能体|自己建的群|好友|群成员|群内智能体|群机器人|接入设备|远程隧道接入|(?:你的|本群)?文件存储|本月下载|单个文件|群人数)/
const AMOUNT = String.raw`\d+(?:\.\d+)?(?:[ \u00a0]?(?:[KMGT]?B|个|台|人))?`
const COUNTS = new RegExp(`^(?:已到上限（${AMOUNT} ?/ ?${AMOUNT}）|(?:已用|大小为|设置为)? ?${AMOUNT}，上限 ?${AMOUNT})。`)
const ACTION = /^(?:[\p{Script=Han} ，、。（）」「→；]|SSH|UTC|\d{1,2}(?=[ 月日:])|:)+。$/u

export function resourceLimitMessage(error: unknown): string | null {
  let at = error
  for (let depth = 0; depth < 4 && at != null; depth++) {
    const value = typeof at === 'object' ? at as { message?: unknown; cause?: unknown } : null
    const message = value ? value.message : at
    if (typeof message === 'string' && message.length <= 512) {
      const line = message.replace(/^Error invoking remote method '[^'\r\n]+': */, '')
        .replace(/^Error: */, '').replace(/^attachments\/[a-z-]+: */, '')
      const subject = SUBJECT.exec(line)?.[0]
      const counts = subject && COUNTS.exec(line.slice(subject.length))?.[0]
      if (subject && counts && ACTION.test(line.slice(subject.length + counts.length))) return line
    }
    at = value?.cause
  }
  return null
}
