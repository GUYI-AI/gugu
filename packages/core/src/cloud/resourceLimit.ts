/**
 * Admission may return just the public sentence (without the PostgREST hint). IPC and persisted
 * uploads can also keep only a string. Match the resource, two quantities and a plain action.
 * Never forward arbitrary provider text, a URL, DETAIL, SQL or a list of device identifiers.
 */
const FILE_SUBJECT = '(?:你的|本群|部门)?文件存储|本月下载|单个文件'
const SUBJECT = new RegExp(String.raw`^(?:团队)?(?:数字员工|智能体|我是群主的群|好友|群成员|群内数字员工|群内智能体|群机器人|接入设备|远程隧道接入|`+FILE_SUBJECT+String.raw`|群人数)`)
const AMOUNT = String.raw`\d+(?:\.\d+)?(?:[ \u00a0]?(?:[KMGT]?B|个|台|人))?`
const COUNTS = new RegExp(`^(?:已到上限（${AMOUNT} ?/ ?${AMOUNT}）|(?:已用|大小为|设置为)? ?${AMOUNT}，上限 ?${AMOUNT})。`)
const ACTION = /^(?:[\p{Script=Han} ，、。（）」「→；]|SSH|UTC|Pro|\d{1,2}(?=[ 月日:])|:)+。$/u

// Provider resets are absolute instants. Format them once at the receiving
// client, including headless tools. A persisted, already-local line is valid too.
const RESET = /\d{4}-\d{2}-01T00:00:00Z/
const LOCAL_RESET = /\d{1,2}月\d{1,2}日 \d{2}:\d{2}/
const FILE = new RegExp(`^文件 ${AMOUNT}，单个文件最大 ${AMOUNT}。请压缩或拆分后上传。$`)
const STORAGE = new RegExp(`^你的文件存储已满（${AMOUNT}/${AMOUNT}），暂时传不了新文件。请清理不用的文件再上传。$`)
const DOWNLOAD = new RegExp(`^本月下载已用完（${AMOUNT}/${AMOUNT}），(?:${RESET.source}|${LOCAL_RESET.source}) 恢复。$`)
const REMAINING = new RegExp(`^本月下载已用 ${AMOUNT}，上限 ${AMOUNT}。下次重置时间为 (?:${RESET.source}|${LOCAL_RESET.source})。$`)
// A group's own refusal, which the plan that caps it follows with who has no cap: a second plain action.
const GROUP = /^(?:群里有 \d+ 人，上限 \d+ 人。已在群里的不受影响，暂时不能再加。|群已满（\d+\/\d+）。(?:移除成员，或调高成员上限|移除成员后再添加|请联系群管理员)。)/
// The other account is full: its count is theirs, so the sentence carries none.
const PEER_FRIENDS = /^对方好友已到上限，暂时无法添加。$/
/** The refusal is about the other account: it says nothing about what this one can still do. */
export const isPeerRefusal = (line: string): boolean => PEER_FRIENDS.test(line)

function localDownloadTime(line: string): string | null {
  const match = RESET.exec(line)
  if (!match) return line
  const instant = new Date(match[0])
  if (!Number.isFinite(instant.getTime())) return null
  const local = new Intl.DateTimeFormat('zh-CN', {
    month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(instant)
  return line.replace(match[0], local)
}

const ABOUT_FILES = new RegExp(`^(?:团队)?(?:文件 |${FILE_SUBJECT})`)

/** Whether an accepted sentence is about a file or its transfer. */
export function isFileLimit(line: string): boolean {
  return ABOUT_FILES.test(line)
}

export function resourceLimitMessage(error: unknown): string | null {
  let at = error
  for (let depth = 0; depth < 4 && at != null; depth++) {
    const value = typeof at === 'object' ? at as { message?: unknown; cause?: unknown } : null
    const message = value ? value.message : at
    if (typeof message === 'string' && message.length <= 512) {
      const line = message.replace(/^Error invoking remote method '[^'\r\n]+': */, '')
        .replace(/^Error: */, '').replace(/^attachments\/[a-z-]+: */, '')
      if (PEER_FRIENDS.test(line) || FILE.test(line) || STORAGE.test(line)) return line
      const group = GROUP.exec(line)?.[0]
      if (group && (group === line || ACTION.test(line.slice(group.length)))) return line
      if (DOWNLOAD.test(line) || REMAINING.test(line)) return localDownloadTime(line)
      const subject = SUBJECT.exec(line)?.[0]
      const counts = subject && COUNTS.exec(line.slice(subject.length))?.[0]
      if (subject && counts && ACTION.test(line.slice(subject.length + counts.length))) return line
    }
    at = value?.cause
  }
  return null
}
