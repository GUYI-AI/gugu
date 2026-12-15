// @@@production-build - dev-only checks (auto-freeze, replica schema validation, worker output validation) turn off
// in a production build. A packaged Electron app never sets NODE_ENV, so a runtime NODE_ENV check keeps every such
// check on for users; the build-time flag decides first, NODE_ENV only for plain Node consumers.
export function isProductionBuild(env: NodeJS.ProcessEnv | undefined = readEnv()): boolean {
  return import.meta.env?.PROD ?? env?.['NODE_ENV'] === 'production';
}

function readEnv(): NodeJS.ProcessEnv | undefined {
  return typeof process !== 'undefined' ? process.env : undefined;
}
