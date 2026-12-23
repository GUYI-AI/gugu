import { engineIdForAgentType } from '@gugu/core/shared/agentModelSelection'
import { chatService } from '@/lib/chat'
import { getRendererSession } from '@/lib/sessionPublication'
import { getAgentPresenceSnapshot } from '@/lib/agentPresenceStore'
import { rosterCell } from '@/lib/rosterChanges'
import { groupSettings, writeGroupSettings } from '../chat/useGroupChatSettings'
import { agentModelSelection } from '@/lib/agentModelReplicas'
import {
  fetchSessionCreateModels,
  fetchPlatformModelCatalog,
  platformProtocolForAgentType,
  readAgentModelSelection,
  setAgentModelSelection,
} from '@/lib/agentModelSelection'
import { offeredInModelPicker } from '@/session/shared/core/agents/platform-model'
import { readPersonalGroupFiles, removePersonalGroupFile } from '@/session/shared/extensions/app-files-core'
import { block, same, errorText, type Target, type Port, type Receipt, type Choice } from './batch'

const skipped = (detail: string): Receipt => ({ status: 'skipped', detail })
const done = (detail: string): Receipt => ({ status: 'done', detail })
type Live = { find: (id: string) => Target | undefined; local: (device: string) => boolean }
export function createDesktopPort(owner: string, live: Live): Port {
  const current = () => getRendererSession()?.user.id === owner
  const token = () => {
    const session = getRendererSession()
    if (!session || session.user.id !== owner) throw new Error('账号已切换')
    return session.access_token
  }
  function valid(target: Target) {
    if (!current()) return undefined
    const next = live.find(target.id)
    if (!next || next.key !== target.key || next.disabled || next.name !== target.name) return undefined
    return next
  }
  const ready = (x: Target) => {
    const state = getAgentPresenceSnapshot(x.id)
    const p = state?.payload
    return state?.deviceOnline &&
      !state.error &&
      state.status === 'idle' &&
      !state.local?.providerBlocker &&
      !state.local?.reviewGate &&
      p?.accountStatus !== 'removed' &&
      p?.deviceId === x.device &&
      p?.agentType &&
      engineIdForAgentType(p.agentType) === x.engine
      ? p
      : null
  }
  const models = async (x: Target) => {
    const presence = ready(x)
    if (!presence || !x.device || !x.engine) throw new Error('设备、引擎或运行状态已变化')
    const protocol = platformProtocolForAgentType(presence.agentType)
    const [state, menu, platform] = await Promise.all([
      readAgentModelSelection(x.id),
      fetchSessionCreateModels(x.device, x.engine, 'general', null, live.local(x.device) ? 'local' : 'machine'),
      protocol ? fetchPlatformModelCatalog() : Promise.resolve([]),
    ])
    const choices: Choice[] = [{ label: '沿用原配置', model: { source: 'default' } }]
    if (menu.harnessState === 'ready') {
      for (const m of menu.models)
        if (m.source === 'harness')
          choices.push({ label: '自有 · ' + m.name, model: { source: 'byok', modelId: m.id } })
    }
    if (protocol) {
      for (const m of platform)
        if (m.enabled && m.protocols.includes(protocol) && offeredInModelPicker(m)) {
          choices.push({ label: '平台 · ' + m.displayName, model: { source: 'platform', modelId: m.id, protocol } })
        }
    }
    const pending = state.applied ? !same(state.desired, state.applied) : state.desired.source !== 'default'
    return { current: state.desired, choices, pending: pending && !state.applyError, issue: state.applyError }
  }
  return {
    current,
    async exportRules(json, name) {
      const { downloadBlob } = await import('@/lib/files/download')
      if (!current()) throw new Error('账号已切换')
      return downloadBlob(new Blob([json], { type: 'application/json;charset=utf-8' }), name)
    },
    async read(task, x) {
      if (!valid(x)) throw new Error('对象或身份已变化，请刷新')
      if (task === 'files') {
        const entries = await readPersonalGroupFiles(token(), owner, x.id)
        return {
          files: entries.map((f) => ({
            ...f,
            locked:
              f.protectedBy === 'author'
                ? '他人上传'
                : f.protectedBy === 'readonly'
                  ? '只读'
                  : f.protectedBy
                    ? '无删除权限'
                    : '',
          })),
        }
      }
      if (task === 'models') return { models: await models(x) }
      if (task === 'append' || task === 'replace') {
        const s = await chatService.getGroupChatSettings(x.id)
        if (!s.can_manage || s.status !== 'active') throw new Error('该群不可管理')
        return { rules: s.group_prompt ?? '' }
      }
      return {}
    },
    async write({ target: x, action: a, skip, restoring }) {
      const target = valid(x)
      if (skip || !target) return skipped('对象或账号已变化')
      if (a.kind === 'rule') {
        if (x.key !== 'group' || block('append', target) || (!a.after.trim() && !restoring))
          return skipped('无权限或规则为空')
        // A batch can target groups never opened in this window. refresh only invalidates
        // an unobserved entry, whereas writeGroupSettings requires its before image.
        await groupSettings.reread(x.id)
        if (!valid(x)) return skipped('对象或账号已变化')
        const latest = await chatService.getGroupChatSettings(x.id)
        const shown = groupSettings.peek(x.id)
        if (
          !valid(x) ||
          !latest.can_manage ||
          latest.status !== 'active' ||
          shown.state !== 'value' ||
          (shown.value.group_prompt ?? '') !== a.before ||
          (latest.group_prompt ?? '') !== a.before
        ) {
          return skipped('原规则或权限已变，请重新预演')
        }
        const updated = await writeGroupSettings(x.id, { group_prompt: a.after || null })
        return (updated.group_prompt ?? '') === a.after.trim()
          ? done('规则已保存')
          : { status: 'unknown', detail: '写入回读不一致，请检查群规则' }
      }
      if (a.kind === 'file') {
        if (target.key !== 'group' || a.file.locked || !a.file.id) return skipped('文件受保护')
        const result = await removePersonalGroupFile(token(), owner, x.id, a.file.id, a.file.revision, () =>
          Boolean(valid(x)),
        )
        if (result === 'changed') return skipped('文件或权限已变，请重新预演')
        return done(result === 'removed' ? '已从群文件移除' : '条目已移除，云端清理待核实')
      }
      if (a.kind === 'message') {
        if (!a.nonce || !a.body.trim() || block(x.key === 'agent' ? 'agents' : 'groups', target))
          return skipped('未确认消息')
        if (a.mention) {
          const roster = await rosterCell(owner, x.id)
          const agent = live.find(a.mention)
          if (
            x.key !== 'group' ||
            !agent ||
            agent.key !== 'agent' ||
            block('agents', agent) ||
            !roster?.seats.some((s) => s.user_id === a.mention) ||
            !a.body.startsWith('@' + agent.name + ' ')
          )
            return skipped('指定 Agent 或群成员已变化')
        }
        const chat = x.key === 'agent' ? await chatService.getOrCreateDM(owner, x.id) : x.id
        const still = valid(x)
        if (!still || block(x.key === 'agent' ? 'agents' : 'groups', still)) return skipped('接收对象已变化')
        const to = x.key === 'agent' ? [x.id] : a.mention ? [a.mention] : []
        await chatService.sendMessage(chat, owner, a.body, a.nonce, 'text', { toUserIds: to })
        return done('已发送')
      }
      if (
        target.key !== 'agent' ||
        target.engine !== a.engine ||
        target.device !== a.device ||
        block('models', target)
      )
        return skipped('Agent 不再空闲或引擎已变')
      const latest = await models(target)
      if (
        !same(latest.current, a.before) ||
        ((latest.pending || latest.issue) && !restoring) ||
        !latest.choices.some((c) => same(c.model, a.after)) ||
        !valid(target) ||
        !ready(target)
      )
        return skipped('状态或可用模型有变化，请重新预演')
      const cell = agentModelSelection.at(x.id)
      const result = await setAgentModelSelection(x.id, a.after)
      if (!current()) return { status: 'unknown', detail: '账号已切换，请重新检查' }
      let state
      try {
        state = await readAgentModelSelection(x.id)
      } catch (e) {
        return { status: 'unknown', detail: '回读失败，勿重复提交。' + errorText(e) }
      }
      if (!current()) return { status: 'unknown', detail: '账号已切换，已停止回写' }
      cell.set(state)
      if (!same(state.desired, a.after)) return { status: 'unknown', detail: '目标与云端记录不一致，请刷新' }
      if (state.applyError) return { status: 'failed', detail: state.applyError }
      if (!result.ok) return { status: 'pending', detail: '已提交，设备回执待核实。' + result.error }
      if (result.applied === 'next-session') return { status: 'pending', detail: '下次会话生效' }
      if (!state.applied || !same(state.applied, a.after)) return { status: 'pending', detail: '等待设备回写' }
      const context =
        result.nativeSession === 'replaced'
          ? '原生会话已更换'
          : result.nativeSession === 'preserved'
            ? '已延续原生会话'
            : result.nativeSession === 'route-switched'
              ? '计费路径已切换'
              : ''
      return done(
        [result.applied === 'reload' ? '已重开会话' : '已即时切换', context, result.warning]
          .filter(Boolean)
          .join(' · '),
      )
    },
  }
}
