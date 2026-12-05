// 宿主(主进程)那一侧:`agents.list` 的持有者,与它读「登录已失效」标记用的那把键。
export { AgentConfigListOwner, type AgentAuthCell, type AgentListProvider } from './agents-list';
export { AuthExpiryMarks } from '../runtime/auth-expiry';
export { authExpiryHomeKey, homeKeyedAuthExpiryPersistence } from '../node/auth-expiry-file';
