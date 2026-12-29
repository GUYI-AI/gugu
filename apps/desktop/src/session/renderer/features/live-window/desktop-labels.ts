import { registerLocaleNamespace } from '@/i18n/runtime';
import { useTranslation } from 'react-i18next';

registerLocaleNamespace('liveWindow', {
  'en-US': { show: 'Show picture', hide: 'Hide picture', sidebar: 'Open in sidebar', web: 'Browser', computer: 'Computer', sources: 'Sources', usingBrowser: 'Using browser', usingComputer: 'Using computer', disconnected: 'Computer disconnected' },
  'zh-CN': { show: '显示画面', hide: '收起画面', sidebar: '在侧边栏打开', web: '浏览器', computer: '电脑', sources: '画面来源', usingBrowser: '正在用浏览器', usingComputer: '正在用电脑', disconnected: '电脑已断开' },
});
export function useLiveWindowLabels() { return useTranslation('liveWindow').t; }
