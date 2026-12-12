/** An agent's picture: the formats it may be, its largest upload, and where its bytes live in the `avatars` bucket. */
export const AGENT_AVATAR_MAX_BYTES = 5 * 1024 * 1024

export const AGENT_AVATAR_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

export type AgentAvatarValidationCode = 'invalid-type' | 'too-large' | 'empty-file'

export function validateAgentAvatarFileCode(file: { type: string; size: number }): AgentAvatarValidationCode | null {
  if (!AGENT_AVATAR_MIME_TYPES.includes(file.type as (typeof AGENT_AVATAR_MIME_TYPES)[number])) return 'invalid-type'
  if (file.size > AGENT_AVATAR_MAX_BYTES) return 'too-large'
  if (file.size <= 0) return 'empty-file'
  return null
}

function agentAvatarExtension(mimeType: string): string {
  switch (mimeType) {
    case 'image/jpeg': return 'jpg'
    case 'image/gif': return 'gif'
    case 'image/webp': return 'webp'
    default: return 'png'
  }
}

/** Storage owns the object key shape; callers should not concatenate avatar paths. The first `.` segment is the uploader (bucket RLS). */
export function agentAvatarStoragePath(ownerId: string, agentId: string, mimeType: string, nonce: string): string {
  return `${ownerId}.${agentId}-${nonce}.${agentAvatarExtension(mimeType)}`
}

export function managedAgentAvatarPath(publicUrl: string | null | undefined): string | null {
  if (!publicUrl) return null
  const marker = '/object/public/avatars/'
  const index = publicUrl.indexOf(marker)
  if (index < 0) return null
  const path = publicUrl.slice(index + marker.length).split(/[?#]/)[0]
  // agent-look/ 下是(已退役的助理形象)所有 agent 共用的定格图,不归任何一只 agent 管:换照片时 ❌ 去删它。
  // 按路径判:那里的东西整套由后端清掉(gugu-supabase),这一条随它一起删。
  if (path.startsWith('agent-look/')) return null
  return path || null
}

/** The picture an avatar write replaced, when it is one of ours and no longer used: the caller removes it. */
export function replacedAgentAvatarPath(previous: string | null | undefined, next: string | null | undefined): string | null {
  const previousPath = managedAgentAvatarPath(previous)
  return previousPath && previousPath !== managedAgentAvatarPath(next) ? previousPath : null
}

/** How one transport reaches storage and the agent's row: the renderer's supabase-js, or the agent's own MCP server. */
export type AgentAvatarStore<Saved> = {
  /** Puts the bytes at `path` in the `avatars` bucket; its public URL. */
  upload(path: string, file: File): Promise<string>
  remove(path: string): Promise<void>
  /** Writes `users.avatar` (and clears the picture it replaced); what it returns is the caller's answer. */
  save(url: string): Promise<Saved>
}

/**
 * Both transports (the owner's settings, the agent's own profile_update) upload a picture they checked, in their own words,
 * under a new key and save its URL: a new URL each time, so no cache shows the old picture as the new one (#6314). A save that
 * fails takes the uploaded bytes back.
 */
export async function setOwnedAgentAvatar<Saved>(
  store: AgentAvatarStore<Saved>, ownerId: string, agentId: string, file: File,
): Promise<Saved> {
  const path = agentAvatarStoragePath(ownerId, agentId, file.type, crypto.randomUUID())
  const url = await store.upload(path, file)
  try {
    return await store.save(url)
  } catch (error) {
    await store.remove(path).catch((cleanupError: unknown) => {
      throw new Error(error instanceof Error ? error.message : String(error), { cause: { saveError: error, cleanupError } })
    })
    throw error
  }
}
