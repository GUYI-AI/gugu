import { afterEach, expect, it } from 'vitest'
import { parseSystemNotice } from '../../../../packages/core/src/shared/ui/systemNotice'
import { setLocalePreference } from '../../../../apps/desktop/src/i18n'
import { systemNoticeText } from '../../../../apps/desktop/src/lib/systemNoticeText'

afterEach(() => { setLocalePreference('zh-CN') })

// A person or an agent added to a topic (chat.insert_group_member): its own kind, so that a client that does not know it
// shows the server's sentence, never「joined the group」.
it('reads a topic’s join notice and says it of the topic, not the group', () => {
  const notice = parseSystemNotice({ id: 'm1', content_type: 'system', sender_user_id: null, client_message_id: 'topic-member-joined:m1:u1' })
  expect(notice).toEqual({ kind: 'member-joined', userIds: ['u1'], topic: true })
  expect(systemNoticeText(notice, 'Alice 加入了话题')).toBe('Alice 加入了话题')
  setLocalePreference('en-US')
  expect(systemNoticeText(notice, 'Alice 加入了话题')).toBe('Alice joined the topic')
})
