import type {
  AgentAuthContext,
  AgentAuthStatus,
  HarnessModelCredentialStatus,
} from '@gugu/session-core/agents/plugins';
import { authenticatedFromEnv, outputFromExecError } from './auth';

const AUTH_STATUS_TIMEOUT_MS = 5_000;
const MODEL_LIST_TIMEOUT_MS = 15_000;

// OpenCode and its forks recognize the same provider credential variables.
const FAMILY_PROVIDER_API_ENV_VARS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'];

// Both mimo and OpenCode returned the same auth-list count footer. It does not establish a particular provider credential.
/** Read whether this engine has any credentials. Model selection needs a provider-specific reading. */
export function opencodeFamilyAuthStatus(
  providerApiEnvVars: string[] = FAMILY_PROVIDER_API_ENV_VARS
): (ctx: AgentAuthContext) => Promise<AgentAuthStatus> {
  return async (ctx) => {
    const envStatus = authenticatedFromEnv(ctx, providerApiEnvVars);
    if (envStatus.kind === 'authenticated') return envStatus;

    try {
      const { stdout, stderr } = await ctx.exec(ctx.cli, ['auth', 'list'], {
        timeout: AUTH_STATUS_TIMEOUT_MS,
      });
      return statusFromAuthListOutput(`${stdout}\n${stderr}`);
    } catch (error) {
      return statusFromAuthListOutput(outputFromExecError(error));
    }
  };
}

export function statusFromAuthListOutput(output: string): AgentAuthStatus {
  const match = output.match(/\b(\d+)\s+credentials?\b/i);
  if (!match) return { kind: 'unknown' };
  return Number(match[1]) > 0 ? { kind: 'authenticated' } : { kind: 'unauthenticated' };
}

/** Credential sources are per provider. A missing file and an unreadable source have different meanings. */
type OpencodeFamilyBrand = {
  /** `~/.local/share/<x>/auth.json` 与 `~/.cache/<x>/models.json` 的目录名。 */
  dataDirName: string;
  /** `~/.config/<x>/<configFileBase>.json[c]` —— 全局配置文件的主名。 */
  configFileBase: string;
  /**
   * 用户把这家数据根挪走的品牌变量(在 agent-env 白名单里的那类,如 `MIMOCODE_HOME`)。
   * 设了而 `fsFollowsConfigRoot` 为假 ⇒ 手上这把 fs 照不到引擎真读的那份 ⇒ `'unknown'`
   * (与 kimi auth 的 guard 同构,理由见 `AgentAuthContext.fsFollowsConfigRoot`)。
   */
  homeEnvVar?: string;
  /** The brand's own provider when models.dev does not list it: its credential variables are known here. */
  builtinProvider?: { id: string; envVars: readonly string[] };
  /** The engine's own model list, its word on what runs for a provider it holds no credential for. */
  modelList: {
    args: (cliVersion: string | null | undefined) => string[];
    /**
     * It lists paid models too (MiMo Code's `xiaomi/*`, Kilo's gateway), so the price it reports decides. Unset: it
     * lists nothing that needs a credential (OpenCode drops its priced models without a key, `provider/provider.ts`).
     */
    priced?: boolean;
  };
};

async function readJson(ctx: AgentAuthContext, path: string): Promise<
  { kind: 'ok'; value: unknown } | { kind: 'absent' } | { kind: 'unreadable' }
> {
  try {
    const content = await ctx.fs.read(path);
    return content === null ? { kind: 'absent' } : { kind: 'ok', value: JSON.parse(content) };
  } catch {
    // A file we cannot read or parse cannot establish that a provider lacks credentials.
    return { kind: 'unreadable' };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Whether this model can run with what the machine has: a credential for its provider, or the engine serving it
 * without one. Each of these engines has free models, and only the engine knows which, so it is asked.
 */
// #4956 Judge this model's provider, never the family as a whole: a login for one provider says nothing of another.
export function opencodeFamilyModelCredential(
  brand: OpencodeFamilyBrand
): (ctx: AgentAuthContext, modelId: string) => Promise<HarnessModelCredentialStatus> {
  const providerCredential = opencodeFamilyProviderCredential(brand);
  return async (ctx, modelId) => {
    const credential = await providerCredential(ctx, modelId);
    if (credential === 'credentialed') return credential;
    return (await runsWithoutCredential(ctx, brand, modelId)) ? 'credentialed' : credential;
  };
}

/** Ask the engine itself. A failed read throws: the host logs it and reports `'unknown'`. */
async function runsWithoutCredential(ctx: AgentAuthContext, brand: OpencodeFamilyBrand, modelId: string): Promise<boolean> {
  // The whole list: asked for one provider it does not list, the engine exits with an error.
  const args = brand.modelList.args(ctx.cliVersion);
  const { stdout } = await ctx.exec(ctx.cli, args, { timeout: MODEL_LIST_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  return listsAsRunnable(stdout, modelId, brand.modelList.priced);
}

/** One line per model, `provider/model` first; `--verbose` puts the model's JSON under it. */
function listsAsRunnable(output: string, modelId: string, priced: boolean | undefined): boolean {
  const lines = output.split(/\r?\n/);
  // MiMo Code appends the context window to the id line.
  const lineOf = (id: string) => lines.findIndex((line) => line === id || line.startsWith(`${id} `));
  // A session offers a reasoning level as `provider/model/level`; the list names the model alone.
  const listed = lineOf(modelId);
  const at = listed < 0 ? lineOf(modelId.slice(0, modelId.lastIndexOf('/'))) : listed;
  if (at < 0) return false;
  if (!priced) return true;
  const end = lines.indexOf('}', at + 1);
  if (lines[at + 1] !== '{' || end < 0) throw new Error(`no facts listed for ${modelId}`);
  const facts: unknown = JSON.parse(lines.slice(at + 1, end + 1).join('\n'));
  return isRecord(facts) && isRecord(facts.cost) && facts.cost.input === 0;
}

function opencodeFamilyProviderCredential(
  brand: OpencodeFamilyBrand
): (ctx: AgentAuthContext, modelId: string) => Promise<HarnessModelCredentialStatus> {
  return async (ctx, modelId) => {
    const slash = modelId.indexOf('/');
    if (slash <= 0) return 'unknown';
    const providerId = modelId.slice(0, slash);

    const env: Partial<AgentAuthContext['env']> = ctx.env;
    const relocated = brand.homeEnvVar ? env[brand.homeEnvVar]?.trim() : undefined;
    if (relocated && !ctx.fsFollowsConfigRoot) return 'unknown';

    // 1. 已存凭据(auth.json 的键 = providerID)。⚠️ Object.hasOwn,❌ `in`:
    //    后者走原型链,provider 恰好叫 `constructor`/`toString` 时会把空表判成有凭据。
    const auth = await readJson(ctx, `.local/share/${brand.dataDirName}/auth.json`);
    if (auth.kind === 'unreadable') return 'unknown';
    if (auth.kind === 'ok') {
      if (!isRecord(auth.value)) return 'unknown';
      if (Object.hasOwn(auth.value, providerId)) return 'credentialed';
    }

    const envNames = brand.builtinProvider?.id === providerId ? brand.builtinProvider.envVars
      : modelsDevEnvNames(await readJson(ctx, `.cache/${brand.dataDirName}/models.json`), providerId);
    if (envNames === null) return 'unknown';
    if (envNames.some((name) => Boolean(env[name]?.trim()))) return 'credentialed';

    // A global provider override makes the verdict unknown. The home-relative reader cannot see project config.
    // The known blind spot is a catalogued provider configured only in a project. It may preselect the platform, which is visible and reversible; providers outside the snapshot remain unknown.
    for (const ext of ['json', 'jsonc']) {
      const config = await readJson(ctx, `.config/${brand.dataDirName}/${brand.configFileBase}.${ext}`);
      if (configLeavesUnknown(config, providerId)) return 'unknown';
    }

    return 'uncredentialed';
  };
}

/** The provider's credential variables from the engine's models.dev snapshot; `null` when the snapshot cannot say. */
function modelsDevEnvNames(models: Awaited<ReturnType<typeof readJson>>, providerId: string): readonly string[] | null {
  if (models.kind !== 'ok' || !isRecord(models.value)) return null;
  // 同样 Object.hasOwn:方括号取值也会摸到原型(`['constructor']`)。
  const providerEntry = Object.hasOwn(models.value, providerId)
    ? models.value[providerId]
    : undefined;
  if (!isRecord(providerEntry)) return null;
  return Array.isArray(providerEntry.env)
    ? providerEntry.env.filter((name): name is string => typeof name === 'string')
    : [];
}

/** One global config file: unreadable, or the user defined this provider there, leaves the verdict `'unknown'`. */
function configLeavesUnknown(config: Awaited<ReturnType<typeof readJson>>, providerId: string): boolean {
  if (config.kind === 'unreadable') return true;
  if (config.kind !== 'ok' || !isRecord(config.value)) return false;
  const providers = config.value.provider;
  return isRecord(providers) && Object.hasOwn(providers, providerId);
}
