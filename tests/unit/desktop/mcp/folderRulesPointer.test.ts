// A write a chat's folder rule refused, as an agent's tool reads it: the server's refusal names the statement, and the
// tool server adds where the agent reads that chat's rules — for the attachments route and the folder's own RPCs alike.
import { describe, expect, test } from 'vitest'
// @ts-expect-error — 注入式 MCP server 是无类型 .mjs；运行时 import 可用。
import { RpcHttpError, withFolderRulesPointer } from '../../../../apps/desktop/electron/mcp/gugu-im-server.mjs'
import { AttachmentsError } from '../../../../packages/core/src/cloud/attachmentsApi'

const SAID = 'A folder rule of this chat does not allow putting /contracts/a.txt there. The rule (line 2, in match "/contracts/**"): deny create. Read the chat\'s folder rules to see what is allowed here.'
const POINTER = ' — workspace__rules (in the catalog) reads them.'

describe('withFolderRulesPointer', () => {
  test('attachments/place and attachments/commit refused by a rule', () => {
    const refusal = new AttachmentsError('place', 400, 'workspace_rule_denied', SAID, '{"line":2}')
    expect(withFolderRulesPointer(refusal)).toBe(refusal)
    expect(refusal.message).toBe(`attachments/place: ${SAID}${POINTER}`)
  })

  test('a folder RPC refused by a rule (its hint is the last part of what PostgREST said)', () => {
    const refusal = new RpcHttpError(400, { detail: `${SAID} — {"line":2} — workspace_rule_denied` })
    expect(withFolderRulesPointer(refusal).message).toBe(`command RPC HTTP 400: ${SAID} — {"line":2} — workspace_rule_denied${POINTER}`)
  })

  test('any other refusal is as it was', () => {
    for (const other of [
      new AttachmentsError('place', 409, 'read_only', 'a.pdf is read-only'),
      new RpcHttpError(400, { detail: 'name taken — workspace_name_taken' }),
      new Error('workspace_rule_denied'),
    ]) {
      const before = other.message
      expect(withFolderRulesPointer(other).message).toBe(before)
    }
  })
})
