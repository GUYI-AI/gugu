import type { PageSpace, ReachableSpace } from './account-process-mode'

// Rows are listed outside the account that made them. Keep only public addresses and the small, rendered PNGs.
function publicAvatar(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 4096 || !URL.canParse(value)) return false
  const url = new URL(value)
  return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !url.search && !url.hash
}

const localMark = (value: unknown) => typeof value === 'string' && value.length <= 384 * 1024
  && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value)

function readReach(value: unknown): ReachableSpace[] {
  if (!Array.isArray(value)) throw new Error('The spaces an account can enter are a list')
  return value.slice(0, 100).map((entry: unknown) => {
    const { accountId, name, key } = (entry ?? {}) as Partial<Record<'accountId' | 'name' | 'key', unknown>>
    if (typeof accountId !== 'string' || typeof name !== 'string' || typeof key !== 'string') throw new Error('A space an account can enter is an account, a name and a key')
    return { accountId: accountId.slice(0, 64), name: name.slice(0, 200), key: key.slice(0, 200) }
  })
}

export function readPageSpace(value: unknown): PageSpace {
  const raw = value as { kind?: unknown; name?: unknown; reach?: unknown } | null
  if (!raw || (raw.kind !== 'personal' && raw.kind !== 'organization') || (raw.name !== null && typeof raw.name !== 'string')) throw new Error('A space is a kind (personal or organization) and a name')
  const { address, avatarUrl, logo, logoDark } = raw as Partial<PageSpace>
  return { kind: raw.kind, name: raw.name === null ? null : raw.name.slice(0, 200), ...(raw.reach === undefined ? {} : { reach: readReach(raw.reach) }),
    ...(raw.kind === 'personal' && publicAvatar(avatarUrl) ? { avatarUrl } : {}),
    ...(raw.kind === 'organization' && localMark(logo) ? { logo } : {}),
    ...(raw.kind === 'organization' && localMark(logoDark) ? { logoDark } : {}),
    ...(typeof address === 'string' ? { address: address.slice(0, 320) } : {}) }
}
