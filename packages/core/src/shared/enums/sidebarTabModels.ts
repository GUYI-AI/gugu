// 'assistant'(#7199 个人助理)只在手机壳里有:桌面上它是最左栏那一格打开的会话页视图(在 'tasks' 底下),❌ 进这个列表。
export type SidebarTab = 'assistant' | 'tasks' | 'chats' | 'contacts' | 'team' | 'settings'

export const SIDEBAR_TABS: SidebarTab[] = ['tasks', 'chats', 'contacts', 'settings']

// The phone rail and swipe pager share these roots. Projects remain a pushed page.
// 'team' is shown only to an account whose edition has a phone page for its organization.
export const MOBILE_TABS: SidebarTab[] = ['chats', 'contacts', 'team', 'settings']
