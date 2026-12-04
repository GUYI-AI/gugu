// id 收敛第三刀：**边界带类型标签的 id**。
//
// 存储层照旧裸 UUID（identity.users.id 是 Supabase Auth 发的，人和 agent 同表同列，存储层加不了前缀）。
// 越过 MCP 工具边界、进入 agent 提示词或界面的 id 一律带类型：`session:<uuid>` /
// `msg:<uuid>` / `agent:<uuid>` / `user:<uuid>` / `chat:<uuid>`。三串裸 UUID 印在一起谁也
// 认不出哪个是哪个；带了类型，传错 id 当场报错（"expected a session: id but got a chat: id"），
// 而不是静默 not found。编解码只在这里做一次，双向强制。历史会话文本里仍是旧格式（裸 UUID）：
// 解码器对旧格式报错并指明正确形态，agent 拿工具最新返回的值即可。

/** @typedef {'session' | 'msg' | 'agent' | 'user' | 'chat' | 'gugu' | 'extension' | 'device' | 'schedule' | 'post' | 'reply'} TypedIdKind */

/** @type {readonly TypedIdKind[]} */
export const TYPED_ID_KINDS = Object.freeze(['session', 'msg', 'agent', 'user', 'chat', 'gugu', 'extension', 'device', 'schedule', 'post', 'reply'])

// Kinds no tool writes any more, whose ids stay in stored text (old envelopes, links): still read as typed ids of another
// kind, never as a bare id, and never wrapped again.
const RETIRED_KINDS = Object.freeze(['project'])

/**
 * A storage id is opaque text: a message the host writes itself can carry a structured key
 * (`turn-failure:batch:<hash>`), so a colon alone does not make an id typed. Only a known kind
 * prefix does — that is the double encoding this refuses. Decoding splits at the first colon, so
 * `msg:turn-failure:batch:<hash>` round-trips to the stored id.
 *
 * @param {TypedIdKind} kind
 * @param {string} raw storage-form id (bare)
 * @returns {string}
 */
export function encodeTypedId(kind, raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new Error(`cannot encode an empty ${kind} id`)
  }
  if ([...TYPED_ID_KINDS, ...RETIRED_KINDS, 'aid'].some((typed) => raw.startsWith(`${typed}:`))) {
    throw new Error(`refusing to double-encode "${raw}" as a ${kind}: id`)
  }
  return `${kind}:${raw}`
}

/**
 * Decode an agent-supplied id of the expected kind back to its storage form. Fails loud on a bare id
 * (the pre-prefix format) and on a mismatched kind — both are the exact mistakes the prefix exists
 * to catch.
 *
 * @param {TypedIdKind} kind
 * @param {unknown} value
 * @param {string} field the parameter name, for the error message
 * @returns {string}
 */
export function decodeTypedId(kind, value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field}: expected a ${kind}: id, got ${JSON.stringify(value)}`)
  }
  const trimmed = value.trim()
  const separator = trimmed.indexOf(':')
  if (separator === -1) {
    throw new Error(
      `${field}: expected a ${kind}: id (${kind}:<id>), got the bare id "${trimmed}" — pass the exact value the tool returned`,
    )
  }
  const prefix = trimmed.slice(0, separator)
  const raw = trimmed.slice(separator + 1)
  if (prefix !== kind) {
    throw new Error(`${field}: expected a ${kind}: id but got a ${prefix}: id ("${trimmed}")`)
  }
  if (raw.length === 0) throw new Error(`${field}: ${kind}: id has no value ("${trimmed}")`)
  return raw
}

/**
 * Tolerant read for text the host wrote itself in either era (persisted envelopes predate the
 * prefix): a prefixed id of the expected kind decodes, a bare id passes through, a prefixed id of
 * another kind fails loud.
 *
 * @param {TypedIdKind} kind
 * @param {unknown} value
 * @returns {string | null}
 */
export function readTypedIdLenient(kind, value) {
  if (typeof value !== 'string' || value.trim().length === 0) return null
  const trimmed = value.trim()
  const separator = trimmed.indexOf(':')
  if (separator === -1) return trimmed
  const prefix = trimmed.slice(0, separator)
  if (!TYPED_ID_KINDS.includes(/** @type {TypedIdKind} */ (prefix)) && !RETIRED_KINDS.includes(prefix)) return trimmed
  if (prefix !== kind) return null
  const raw = trimmed.slice(separator + 1)
  return raw.length > 0 ? raw : null
}

/** @typedef {{ kind: 'user', id: string } | { kind: 'gugu', number: number }} IdentityAddress */

/**
 * 身份地址(#5048,owner 2026-09-05):agent 在任何收身份的位置都可以写两种 typed 形态 ——
 * `user:<uuid>`(canonical `identity.users.id`)或 `gugu:<咕咕号>`(同一个身份的短写法:几个 token,
 * 而不是一个 uuid 的 25-30 个)。这里只做**语法**:`gugu:` 要换成 uuid 得问一份名录,那是各条腿自己的事
 * (chat 腿问 identity.search_users,session_message 的 roster 腿问 session_peers),解析都发生在任何
 * 副作用之前。裸 uuid、裸数字、别的类型一律当场报错并指明两种正确形态 —— 裸数字与 chat_id 收的
 * public_id 同形,前缀是唯一能识破「填错格」的东西。
 *
 * 号限 1-9 位:与 identity.search_users 的精确号支同一条上限(int4),10 位以上在名录里必然落空。
 *
 * @param {unknown} value
 * @param {string} field the parameter name, for the error message
 * @returns {IdentityAddress}
 */
export function decodeIdentityAddress(value, field) {
  // `user:` 是信封(from_id、participant_id)与 message_members 写出来的那一种,agent 照抄就能用;`aid:` 是分享浮层
  // 「Agent ID」那一栏的写法(owner 2026-09-16)。两种解出同一个东西,报错里写信封那一种(2026-11-27:信封里出现的写法,
  // 在所有工具入参里原样能用)。
  const forms = 'user:<id> as an envelope\'s from_id gives it, or gugu:<number>'
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field}: expected an identity address (${forms}), got ${JSON.stringify(value)}`)
  }
  const trimmed = value.trim()
  const separator = trimmed.indexOf(':')
  if (separator === -1) {
    throw new Error(
      `${field}: expected an identity address (${forms}), got the bare value "${trimmed}" — pass it with its user: prefix exactly as an envelope or a tool gave it, or gugu:<number> for a gugu number`,
    )
  }
  const prefix = trimmed.slice(0, separator)
  const raw = trimmed.slice(separator + 1)
  if (prefix === 'aid' || prefix === 'user') {
    if (raw.length === 0) throw new Error(`${field}: ${prefix}: has no id after the prefix ("${trimmed}")`)
    return { kind: 'user', id: raw }
  }
  if (prefix === 'gugu') {
    if (!/^[1-9][0-9]{0,8}$/.test(raw)) {
      throw new Error(`${field}: gugu:<number> needs a positive integer (1-9 digits), got "${trimmed}"`)
    }
    return { kind: 'gugu', number: Number(raw) }
  }
  throw new Error(`${field}: expected an identity address (${forms}) but got a ${prefix}: id ("${trimmed}")`)
}
