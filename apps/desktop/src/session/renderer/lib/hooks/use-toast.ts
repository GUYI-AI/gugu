import { closeNotice, dismissNotice, notify } from '../../../../lib/notices';

// 会话页的提示出口。实现在 lib/notices(全 app 一份,#137);这里只保留会话页一直在用的名字。
const toast = notify;

function useToast() {
  return { toast };
}

export { closeNotice, dismissNotice, toast, useToast };
