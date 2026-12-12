// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { i18n } from '../../../../apps/desktop/src/i18n'
import { confirmConversationAction } from '../../../../apps/desktop/src/lib/confirmDanger'

const showModal = vi.hoisted(() => vi.fn((_name: string, options: { onClose(): void }) => options.onClose()))
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal }))

it('names the topic and makes clear it disappears from every member’s list', async () => {
  await confirmConversationAction('delete-chat', 'topic', '讨论')
  expect(showModal).toHaveBeenCalledWith('confirmActionModal', expect.objectContaining({
    description: '删除话题「讨论」？所有成员的列表中都将不再显示该话题。',
  }))
})

it('offers a Gugu ID search or an invitation and explains how to create an agent', () => {
  expect.soft(i18n.t('contacts:friendSearch.noResultsHint')).toContain('咕咕号')
  expect.soft(i18n.t('contacts:friendSearch.noResultsHint')).toContain('邀请对方加入')
  expect.soft(i18n.t('contacts:panel.noAgentsPageHint')).toContain('用一句话描述需求即可新建')
})
