type ImportMetaWithEnv = ImportMeta & { env?: { VITE_BUILD?: string } };

const env = (import.meta as ImportMetaWithEnv).env;
const isCanary = env?.VITE_BUILD === 'canary';

// 真正的包身份(appId `com.gugu.app`,Mac 是 `nextmind.gugu`(#7394) / productName「咕咕」/ 产物名)在仓根
// electron-builder.cjs 里,不在这儿。
export const PRODUCT_NAME = isCanary ? 'gugu Canary' : 'gugu';
