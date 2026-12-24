export const UI_EVENTS = {
  closeContextMenus: '__close_context_menus',
  updateReady: '__update_ready',
  updateStatus: '__update_status',
  // @@@5813 「更新说明」:设置→关于里那一行点了 → App 层常挂的 ReleaseNotesOpener 把人带到网页上。
  // 装完新版第一次打开时它自己会弹一次,这个事件只是让人随时能再翻一遍。
  openReleaseNotes: '__open_release_notes',
  // 设置 → 关于里重新打开首次登录的功能导览。
  reopenProductTour: '__reopen_product_tour',
  notificationClicked: '__notification_clicked',
  openUnreadMessage: '__open_unread_message',
  togglePasswordVisibility: '__ui_toggle_password_visibility',
  groupCollabChanged: '__group_collab_changed',
  // @@@1877 本机 Agent 删除成功后广播 { agentUserId }：会话列表(chat store)与已打开的群成员抽屉(ChatAreaPanel)
  // 据此即时把该 Agent 从各自 surface 乐观移除，与通讯录的即时更新看齐，不再等 realtime/refetch 兜底(1–3s 残留)。
  ownedAgentRemoved: '__owned_agent_removed',
  // #6091 会话页「重命名」弹窗改了自有 agent 的名字后广播 { agentUserId, displayName }:通讯录据此重新拉一遍,
  // 聊天页 / 资料卡 / 分享浮层读的都是通讯录那一份,❌ 让它们挂着旧名等 realtime。
  ownedAgentRenamed: '__owned_agent_renamed',
  quoteMessage: '__chat_quote_message',
  composerAttachFiles: '__chat_composer_attach_files',
  // @@@sessionpage 分享 — 会话页头部点了分享:main 转达「分享这个 agent」,由 gugu 渲染层用自己的
  // 通讯录数据打开既有的 SharePosterDialog(contact QR 名片)。
  sessionpageShareAgent: '__sessionpage_share_agent',
  // 设置「关于」与会话页报障入口共用同一个全局反馈弹窗(product spec)。
  sessionpageOpenFeedback: '__sessionpage_open_feedback',
  /** The organization pages of a managed account: `detail.section` names one (`usage`, …). */
  openOrganization: 'gugu:open-organization',
  /** The person changed which Apps the account may use: this device asks its edition again at once. */
  accountAppsChanged: 'gugu:account-apps-changed',
  // 会话页要打开设置(⌘, / 应用菜单 / 命令面板 / 浏览器工具栏):设置是壳的弹窗(product spec),
  // detail = { section?: ActiveSection },缺省落在「账户」。
  openSettings: '__open_settings',
  repairCustomModelRoute: '__repair_custom_model_route',
  // 设置弹窗里开出去的东西要带人去别的页(搬家结果页「去资源库重新连接」):先收起设置弹窗,不然盖在新页上面。
  closeSettings: '__close_settings',
  // 手机的全局设置与资料页打开同一份连接应用流程。
  openContact: '__open_contact',
  // 会话「详情」的「智能体设置」(detail = { agentUserId }):设置弹窗要通讯录,壳用联系人页那一个 AgentSettingsModal 打开(AgentSettingsHost)。
  openAgentSettings: '__open_agent_settings',
  sessionpageShareAgentUnavailable: '__sessionpage_share_agent_unavailable',
  // #6646 会话页要人当场决定一件事(装扩展的同意框就画在它里面):不在任务 tab 上就切过去。
  sessionpageReveal: '__sessionpage_reveal',
  // 「在本群打开」(app-redesign §5): an App was opened from a chat (detail = { extensionId, chatId? }) — `useOpenApp`.
  openApp: '__open_app',
  // 群的「+ → 新建 Agent」(detail = { chatId }):壳打开这个群,把输入框切成派任务并带上进群
  // —— 建出来的 agent 坐任务座位进群(与 session_spawn 的 chat_id 同一条 birthGroup 链),结果回这个群。
  createAgentInGroup: '__create_agent_in_group',
  // 「添加成员」 (detail = { chatId }): the shell draws the member picker (GroupAddMembersHost).
  addGroupMembers: '__add_group_members',
  // 「添加好友」 from a place that is not a component (detail = { id, name, avatarUrl, currentUserId }): FriendRequestHost.
  requestFriend: '__request_friend',
  // Something was asked of a chat (摩擦单 F10, 真源原则 13): a file or an App beside it (askChat, chat-tabs), a
  // message in its list (askReveal) — the view showing that chat takes it, now or when it shows it.
  chatAsked: '__chat_asked',
  // gugu-dev#181 会话页侧栏「对话」页的两行入口:新建群聊、添加联系人。弹窗是聊天列表那一套,会话页只转达。
  // #6646 扩展详情里点了「转发」:聊天壳用同一个转发页把这个扩展发出去(detail = ExtensionForwardRequest)。
  forwardApp: '__forward_extension',
} as const
