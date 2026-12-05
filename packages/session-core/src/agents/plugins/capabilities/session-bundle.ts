import type { HarnessPlatform } from './platform';
import semver from 'semver';
import { definePluginCapability } from '@gugu/session-shared/plugins';
import z from 'zod';
import type { AgentConfigRoot, AgentFirstRunState } from './session-bundle-agent-home';
import type { HarnessSessionSurface } from './session-bundle-delivery';
import { matchesRuntimeCompatibility } from './session-bundle-runtime-compat';
import { citedEvidenceSchema, hasCitedEvidence } from './session-bundle-evidence';
import { declaresSessionTuiLeg } from './session-bundle-sessionpage';
import { MODEL_CONFIG_DIALECTS } from './session-bundle-model';
import type { SessionBundleDescriptor } from './session-bundle-descriptor';
import { requiredExactRuntimeCompatibility } from './session-bundle-readers';
import type { ISessionBundleBehavior } from './session-bundle-materialization';

export type {
  AgentConfigRoot,
  AgentConfigRootCarryExclusion,
  AgentConfigRootExtraEnv,
  AgentConfigRootSeedFile,
  AgentFirstRunState,
  AgentFirstRunStateContext,
  AgentFirstRunStateFormat,
  AgentHomeGroupId,
  AgentHomeImportGroup,
  AgentHomeImportPath,
  AgentInjectionMode,
  HarnessSkills,
  NativeHome,
  ShellEnv,
} from './session-bundle-agent-home';
export type { HarnessSelfUpdateControl, HarnessSessionChannelKind } from './session-bundle-self-update';
export type {
  CapabilityPackage,
  DirectorySymlinkOverlay,
  GeneratedArtifact,
  GeneratedSymlink,
  JsonMerge,
  JsonOverlay,
  RetiredArtifact,
  TomlOverlay,
} from './session-bundle-artifacts';
export {
  resolveUnitDelivery,
  unitDeliveryIsNativeAnywhere,
  unitDeliveryIsNativeEverywhere,
  type Degradation,
  type HarnessSessionSurface,
  type McpDeliveryExtra,
  type SurfaceScopedUnitDelivery,
  type UnitDelivery,
} from './session-bundle-delivery';
export { matchesRuntimeCompatibility, type SessionRuntimeCompatibility } from './session-bundle-runtime-compat';
export { citedEvidenceSchema, EVIDENCE_CITATION_PATTERN, hasCitedEvidence } from './session-bundle-evidence';
export {
  declaredInjectionTiming,
  declaresSessionTuiLeg,
  type SessionpageHostAdapter,
  type SessionpageInjectionDeclaration,
  type SessionpageInjectionTiming,
  type SessionpageSessionIntegration,
  type SessionpageSessionSurface,
  type SessionTuiDeliveryToolNames,
  type SessionTuiHostAdapter,
  type SessionTuiInterrupt,
  type SessionTuiQuestionAnswer,
} from './session-bundle-sessionpage';
export type {
  AcpConfigRoot,
  SessionCredentialLifecycle,
  SessionCredentialLifecycleBySurface,
} from './session-bundle-credential';
export {
  BASE_SESSION_COEXISTENCE,
  resolveSessionCoexistence,
  SESSION_COEXISTENCE_DIMENSIONS,
  type SessionCoexistence,
  type SessionCoexistenceDimension,
} from './session-bundle-coexistence';
export {
  extensionSkillFolderName,
  mountsExtensionSkillsNatively,
  type ExtensionDelivery,
  type ExtensionSkill,
} from './session-bundle-extension';
export {
  MODEL_CONFIG_DIALECT,
  type ModelConfigDialect,
  type PlatformCallableRoutes,
  type SessionAutonomyCapability,
  type SessionMcpServer,
  type SessionModelCapability,
  type SessionPromptBlocks,
} from './session-bundle-model';
export {
  harnessPinnedEnv,
  harnessSelfUpdateLaunch,
  promptBlocksReplayedEverySpawn,
  requiredExactRuntimeCompatibility,
  resolveSessionCredentialLifecycle,
  sessionMcpDeliveryOn,
} from './session-bundle-readers';
export {
  SESSION_BUNDLE_CHANNEL_MATERIALIZATION_FIELDS,
  SESSION_BUNDLE_UNIT_DIMENSIONS,
  type SessionBundleDescriptor,
  type SessionBundleNativeChannel,
  type SessionMaterializationField,
} from './session-bundle-descriptor';
export type {
  CapabilityUnit,
  ISessionBundleBehavior,
  SessionCapabilityBundle,
  SessionMaterialization,
  SessionMaterializationContext,
} from './session-bundle-materialization';

const degradationSchema = z.object({
  code: z.enum(['unsupported-channel', 'violates-zero-residue', 'upstream-broken', 'unverified']),
  reason: z.string().min(1),
});

const deliverySchema = <const C extends readonly [string, ...string[]], X extends z.ZodRawShape = {}>(
  channels: C,
  extra: X = {} as X
) =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('native'), channel: z.enum(channels), ...extra }),
    z.object({ kind: z.literal('none'), degraded: degradationSchema }),
  ]);

/**
 * ⚠️ `per-surface` 这一支**必须**在 schema 里,不能只有 TS 类型 —— 与下面 `coexistence`
 * 那条同一个坑:`framework.ts` 存的是 `parsed.data`,schema 里少一支,按腿写的声明会在
 * 运行时**静默塌成解析失败或字段消失**,而 tsc 与源码都看着好好的。
 *
 * ⚠️ 只给 `units` 用,`coexistence` 仍用上面那个单值的 `deliverySchema`。
 */
const surfaceScopedDeliverySchema = <const C extends readonly [string, ...string[]], X extends z.ZodRawShape = {}>(
  channels: C,
  extra: X = {} as X
) =>
  z.union([
    deliverySchema(channels, extra),
    z.object({
      kind: z.literal('per-surface'),
      surfaces: z
        .object({
          'acp': deliverySchema(channels, extra).optional(),
          'tui': deliverySchema(channels, extra).optional(),
          'app-server': deliverySchema(channels, extra).optional(),
        })
        .strict(),
    }),
  ]);

const extensionDeliverySchema = z.union([
  z.object({
    kind: z.literal('declarative-bundle'),
    format: z.enum(['claude', 'codex']),
    activation: z.enum(['session-dir', 'isolated-home', 'skill-roots']),
    carries: z.object({
      mcp: z.enum(['manifest', 'none']),
      skills: z.literal('manifest'),
      hooks: z.enum(['manifest', 'none']),
    }),
  }),
  z.object({
    kind: z.literal('event-module'),
    format: z.literal('opencode'),
    scope: z.literal('workspace'),
    carries: z.object({
      mcp: z.literal('none'),
      skills: z.literal('none'),
      systemPrompt: z.literal('none'),
      hooks: z.literal('module'),
    }),
  }),
  z.object({
    kind: z.literal('event-module'),
    format: z.literal('pi'),
    scope: z.literal('workspace'),
    carries: z.object({
      mcp: z.literal('none'),
      skills: z.literal('none'),
      systemPrompt: z.literal('module'),
      hooks: z.literal('module'),
    }),
  }),
  z.object({ kind: z.literal('none'), degraded: degradationSchema }),
]);

/** 提问回答的 schema:取消键非空(空串写进 pty 是无声的 no-op),节拍两个数为正,evidence 规则同中断键。 */
const sessionTuiQuestionAnswerSchema = z.object({
  cancel: z.string().min(1),
  settleMs: z.number().int().positive(),
  maxWaitMs: z.number().int().positive(),
  evidence: z.string().min(1),
}).strict().superRefine((answer, ctx) => {
  if (!hasCitedEvidence(answer.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message: 'tui question answer evidence must cite a checkable source: a URL, or owner/repo@<sha>.',
    });
  }
});

/**
 * 中断键的 schema。三条约束都对应一个真会发生的坏声明:
 * - `sequence` 非空:空串写进 pty 是无声的 no-op,界面照报「已暂停」。
 * - `presses >= 1`:0 次 = 声明了却什么都不发。
 * - `presses > 1` 必须带 `intervalMs`:连着写两个字节多半被引擎当成一次按键,双击语义失效。
 * - `evidence` 带可复核坐标:见 `hasCitedEvidence` —— 非空挡不住「实测」这类无从复核的话。
 */
const sessionTuiInterruptSchema = z.object({
  sequence: z.string().min(1),
  presses: z.number().int().min(1).optional(),
  intervalMs: z.number().int().positive().optional(),
  evidence: z.string().min(1),
}).strict().superRefine((interrupt, ctx) => {
  if (!hasCitedEvidence(interrupt.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message:
        'tui interrupt evidence must cite a checkable source: a URL, or owner/repo@<sha>. '
        + 'Prose such as "实测" is not a citation.',
    });
  }
  if ((interrupt.presses ?? 1) > 1 && interrupt.intervalMs === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['intervalMs'],
      message: 'tui interrupt with presses > 1 must declare intervalMs',
    });
  }
});

/**
 * ⚠️ `envVar` 与 `userPath` 都不许为空:两者缺一,独立 home 要么算不出路径、
 * 要么递不进子进程,而两种失败都是**静默**的(会话照常起,只是读了错的那份配置)。
 */
const importPathSchema = (sibling: boolean) => z.string().min(1).refine((path) =>
  !path.startsWith('/') && !/^[A-Za-z]:/.test(path) && !path.includes('\\')
  && (!path.split('/').includes('..') || sibling && /^\.\.\/[^/]+$/.test(path)),
{ message: 'Import paths must stay inside the declared root (or name one declared sibling file)' });

const extraEnvPathSchema = z.string().min(1).refine(
  (path) => !path.startsWith('/') && !/^[A-Za-z]:/.test(path) && !path.split(/[/\\]/).includes('..'),
  { message: "configRoot.extraEnv paths are relative (to the managed home, the person's root or the person's home), never absolute or `..`" },
);

const agentConfigRootSchema = z
  .object({
    envVar: z.string().min(1),
    injectEnv: z.boolean().optional(),
    envAppends: z.string().regex(/^[A-Za-z0-9._-]+$/).optional(),
    extraEnv: z.array(z.object({
      name: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
      value: z.union([
        z.object({ managed: extraEnvPathSchema }).strict(),
        z.object({ personRoot: extraEnvPathSchema, whenSignIn: z.literal(true).optional() }).strict(),
        z.object({ personHome: extraEnvPathSchema, whenSignIn: z.literal(true).optional() }).strict(),
      ]),
      evidence: z.string().min(1),
    }).strict()).optional(),
    // ⚠️ 必须是 **home 相对**:绝对路径会让影子 home 那一层失效(`join` 直接跳到根),
    //    `..` 会让复制的目标落到影子 home 外面 —— 两种都是往用户机器上乱写。
    userPath: z
      .string()
      .min(1)
      .refine(
        (path) =>
          !path.startsWith('/') &&
          !/^[A-Za-z]:/.test(path) &&
          !path.split(/[/\\]/).includes('..'),
        { message: 'configRoot.userPath 必须是 home 相对路径,❌ 绝对路径、❌ `..`' }
      ),
    evidence: z.string().min(1),
    importGroups: z.array(z.object({
      id: z.enum(['settings', 'hooks', 'mcp', 'rules', 'skills', 'agents', 'models']),
      paths: z.array(z.union([importPathSchema(true), z.object({
        path: importPathSchema(true),
        keys: z.array(z.string().min(1)).optional(),
        omitKeys: z.array(z.string().min(1)).optional(),
        target: importPathSchema(false).optional(),
        isLegacyGeneratedTarget: z.custom<(existing: string) => boolean>((value) => typeof value === 'function').optional(),
      }).strict().refine(
        // The import reads keys only out of JSON(C) and TOML (`parseDocument`); a keyed YAML file fails every import.
        (entry) => !(entry.keys || entry.omitKeys) || /\.(json|jsonc|toml)$/.test(entry.path),
        { message: 'configRoot.importGroups[].paths[].keys/omitKeys only apply to .json/.jsonc/.toml files' },
      )])),
      evidence: z.string().min(1),
    }).strict()),
    credentialPaths: z.array(z.object({ path: z.string().min(1), evidence: z.string().min(1) }).strict()),
    credentialLinks: z.array(z.object({
      path: z.string().min(1), evidence: z.string().min(1),
      directory: z.literal(true).optional(), sharesMcpAuthorization: z.literal(true).optional(), fromHome: z.literal(true).optional(),
    }).strict()).optional(),
    sharedSignIn: z.object({ evidence: z.string().min(1) }).strict().optional(),
    signOutKeepsPersonSignedIn: z.object({ evidence: z.string().min(1) }).strict().optional(),
    upgradeLeavesSessions: z.object({ evidence: z.string().min(1) }).strict().optional(),
    homeSwap: z.object({ evidence: z.string().min(1) }).strict().optional(),
    signInPointer: z.object({
      path: z.string().min(1), keys: z.array(z.string().min(1)).min(1), storedWith: z.string().min(1), evidence: z.string().min(1),
    }).strict().optional(),
    // ⚠️ **必答,但允许为空**:空数组 = 「这一家的配置根里没有派生物,全都要带」,
    //    那是个合法答案;而字段缺省 = 没人看过这一家的配置根里有什么。
    //    ❌ 别再给它 `.min(1)`:那会逼着为了满足 schema 去编一条排除项。
    carryExclusions: z.array(
      z
        .object({
          // 与 userPath / seedFiles 同一把尺子:逃出配置根就是在描述别人机器上的东西。
          path: z
            .string()
            .min(1)
            .refine(
              (path) =>
                !path.startsWith('/') &&
                !/^[A-Za-z]:/.test(path) &&
                !path.split(/[/\\]/).includes('..'),
              { message: 'configRoot.carryExclusions[].path 必须相对配置根,❌ 绝对路径、❌ `..`' }
            ),
          evidence: z.string().min(1),
          upgradeHistory: z.boolean().optional(),
        })
        .strict()
    ),
    historySession: z.custom<NonNullable<AgentConfigRoot['historySession']>>((value) => typeof value === 'function').optional(),
    upgradeSessionKey: z.custom<NonNullable<AgentConfigRoot['upgradeSessionKey']>>((value) => typeof value === 'function').optional(),
    legacyCleanup: z.array(z.object({
      path: importPathSchema(false),
      update: z.custom<NonNullable<AgentConfigRoot['legacyCleanup']>[number]['update']>((value) => typeof value === 'function'),
    }).strict()).optional(),
    seedFiles: z
      .array(
        z
          .object({
            // 与 userPath 同一把尺子:种子文件也是往磁盘上写,逃出配置根就是往用户机器上乱写。
            path: z
              .string()
              .min(1)
              .refine(
                (path) =>
                  !path.startsWith('/') &&
                  !/^[A-Za-z]:/.test(path) &&
                  !path.split(/[/\\]/).includes('..'),
                { message: 'configRoot.seedFiles[].path 必须相对配置根,❌ 绝对路径、❌ `..`' }
              ),
            content: z.string(),
            evidence: z.string().min(1),
          })
          .strict()
      )
      .optional(),
    firstRunState: z
      .array(
        z
          .object({
        relPath: z.union([z.string().min(1), z.custom<AgentFirstRunState['relPath']>((value) => typeof value === 'function')]),
            format: z.enum(['json', 'toml', 'doc']),
            entries: z.custom<AgentFirstRunState['entries']>((value) => typeof value === 'function'),
            evidence: z.string().min(1),
          })
          .strict()
      )
      .optional(),
  })
  .strict();

/**
 * ⚠️ 与 `coexistence`/`sessionTuiInterrupt` 同一个坑:schema 里少这一支,
 * 声明会在运行时被 zod **静默 strip**(framework.ts 存 `parsed.data`)——源码写着、tsc 绿、
 * 读出来恒 undefined,内核于是永远按 idle-only 兜底,一条判据都不会红。
 */
const sessionpageInjectionDeclarationSchema = z.object({
  timing: z.enum(['next-tool-call', 'idle-only']),
  evidence: z.string().min(1),
  deviations: z.string().min(1).optional(),
}).strict().superRefine((declaration, ctx) => {
  if (!hasCitedEvidence(declaration.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message:
        'sessionpage injection timing evidence must cite a checkable source: a URL, or owner/repo@<sha>. '
        + 'Prose such as "实测" is not a citation; an undeclared slot already defaults to idle-only.',
    });
  }
});

const harnessSelfUpdateControlSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('session-env'),
    env: z.record(z.string().min(1), z.string()).refine((env) => Object.keys(env).length > 0, {
      message: 'session-env self-update control must name at least one variable',
    }),
    evidence: citedEvidenceSchema('self-update'),
  }).strict(),
  z.object({
    kind: z.literal('session-argv'),
    args: z.array(z.string().min(1)).min(1),
    evidence: citedEvidenceSchema('self-update'),
  }).strict(),
  z.object({
    kind: z.literal('upstream-blocked'),
    evidence: citedEvidenceSchema('self-update'),
  }).strict(),
]);

const sessionpageTerminalInputDeclarationSchema = z.object({
  submitSeparationMs: z.number().int().positive(),
  evidence: z.string().min(1),
  measurement: z.string().min(1),
}).strict().superRefine((declaration, ctx) => {
  if (!hasCitedEvidence(declaration.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message:
        'sessionpage terminal input evidence must cite a checkable source: a URL, or owner/repo@<sha>. '
        + 'An undeclared slot already means "no separation needed", so an uncited one buys nothing.',
    });
  }
});

const sessionpagePromptInputDeclarationSchema = z.object({
  multiline: z.enum(['bracketed-paste', 'plain']),
  evidence: z.string().min(1),
}).strict().superRefine((declaration, ctx) => {
  if (!hasCitedEvidence(declaration.evidence)) {
    ctx.addIssue({
      code: 'custom',
      path: ['evidence'],
      message: 'sessionpage prompt input evidence must cite a checkable source',
    });
  }
});

const sessionpageSessionIntegrationSchema = z.object({
  identity: z.enum(['addressable', 'none']),
  messageTransport: z.enum(['router', 'local-session', 'none']),
  inbound: z.enum(['deliverable', 'none']).optional(),
  terminalInput: sessionpageTerminalInputDeclarationSchema.optional(),
  promptInput: sessionpagePromptInputDeclarationSchema.optional(),
  hostAdapter: z.enum([
    'claude-rendezvous-v1',
    'codex-app-server-v1',
    'kimi-web-rest-v1',
    'droid-daemon-v1',
    'opencode-serve-attach-v1',
  ]).optional(),
  injection: sessionpageInjectionDeclarationSchema.optional(),
  reason: z.string().min(1).optional(),
});

const semverSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
const semverRangeSchema = z.string().min(1).refine((value) => semver.validRange(value) !== null, {
  message: 'Runtime compatibility ranges must be valid semver ranges',
});
const sessionRuntimeCompatibilitySchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('semver-supported-floor'),
    supportedFloor: semverSchema,
    unsupportedFrom: semverSchema.optional(),
    unsupportedHint: z.string().min(1).optional(),
    versionArgs: z.array(z.string().min(1)).min(1),
    runtime: z.enum(['harness', 'node']).optional(),
  }).strict(),
  z.object({
    kind: z.literal('semver-supported-ranges'),
    supportedRanges: z.array(semverRangeSchema).min(1),
    versionArgs: z.array(z.string().min(1)).min(1),
    runtime: z.enum(['harness', 'node']).optional(),
  }).strict(),
]);

const sessionCredentialLifecycleSchema = z.object({
  delivery: z.enum([
    'child-process-env',
    'process-config',
    'child-process-env+process-config',
    'credential-helper',
    'credential-proxy',
  ]),
  originalProcessRefresh: z.enum(['supported', 'unsupported']),
  recovery: z.enum(['reopen', 'none']),
  inferenceOwner: z.enum(['provider-process', 'app-server-process-thread', 'serve-process-descendants']),
  reopenEntry: z.literal('host-session-reload'),
  sourceChangeSession: z.enum(['preserve', 'replace', 'fork']),
}).strict();

const platformSurfaceInjectionSchema = z.object({
  credentialSinks: z.array(z.object({
    process: z.enum(['visibleClient', 'detachedInference', 'acpAdapter']),
    carrier: z.enum(['processEnv', 'settingsDocumentFile', 'providerConfigArgs', 'spawnEnvConfigDocument', 'acpSessionMeta']),
  }).strict()),
  tokenLifetime: z.enum(['visibleClient', 'detachedInference', 'acpSession', 'acpAdapterProcess']),
  tokenReuseProbe: z.enum(['none', 'liveInferenceProcess', 'heldRecord']),
  modelSlots: z.array(z.enum(['main', 'backgroundUtility'])),
  wired: z.boolean(),
}).strict();

const harnessPlatformSchema: z.ZodType<HarnessPlatform> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('supported'),
    wireProtocol: z.enum(['anthropic-messages', 'openai-responses', 'openai-chat-completions', 'gemini-generate-content']),
    protocols: z.array(z.enum(['anthropic-messages', 'openai-responses', 'openai-chat-completions', 'gemini-generate-content'])).optional(),
    dialect: z.enum(MODEL_CONFIG_DIALECTS),
    injection: z.object({ tui: platformSurfaceInjectionSchema.optional(), cui: platformSurfaceInjectionSchema.optional() }).strict(),
  }).strict(),
  z.object({ kind: z.literal('unsupported'), reason: z.string().min(1) }).strict(),
]);

const sessionBundleDescriptorSchema: z.ZodType<SessionBundleDescriptor> = z.object({
  credentialLifecycle: z.object({
    'acp': sessionCredentialLifecycleSchema.optional(),
    'tui': sessionCredentialLifecycleSchema.optional(),
    'app-server': sessionCredentialLifecycleSchema.optional(),
  }).strict().optional(),
  acpConfigRoot: z.object({
    envVar: z.string().min(1),
    guguHomePath: z.array(z.string().min(1)).min(1),
  }).strict().optional(),
  surfaces: z
    .array(z.enum(['acp', 'tui', 'app-server']))
    .superRefine((surfaces, ctx) => {
      if (new Set(surfaces).size !== surfaces.length) {
        ctx.addIssue({ code: 'custom', message: 'Session bundle surfaces must be unique' });
      }
    }),
  sessionpage: z.object({
    'acp': sessionpageSessionIntegrationSchema.optional(),
    'tui': sessionpageSessionIntegrationSchema.optional(),
  }),
  runtimeCompatibility: z.object({
    'acp': z.union([sessionRuntimeCompatibilitySchema, z.array(sessionRuntimeCompatibilitySchema).min(1)]).optional(),
    'tui': z.union([sessionRuntimeCompatibilitySchema, z.array(sessionRuntimeCompatibilitySchema).min(1)]).optional(),
    'app-server': z.union([sessionRuntimeCompatibilitySchema, z.array(sessionRuntimeCompatibilitySchema).min(1)]).optional(),
  }).strict().optional(),
  units: z.object({
    mcp: surfaceScopedDeliverySchema([
      'plugin-manifest',
      'acp-session',
      'process-config',
      'workspace-config',
      'system-config-overlay',
      'config-file',
      'config-file-argv',
      'extension-event',
    ], { transports: z.array(z.enum(['stdio', 'http'])).optional() }),
    env: surfaceScopedDeliverySchema(['child-process']),
    model: surfaceScopedDeliverySchema([
      'session-config',
      'process-config',
      'argv',
      'config-file',
      'system-config-overlay',
    ]),
    autonomy: surfaceScopedDeliverySchema(['session-mode', 'process-config', 'argv', 'config-file']),
    promptBlocks: surfaceScopedDeliverySchema([
      'system-meta',
      'developer-instructions',
      'argv-append',
      'prompt-file-argv',
      'session-context',
      'process-config',
      'extension-event',
      'session-prompt-file',
      'hook-ephemeral',
    ]),
  }),
  extension: extensionDeliverySchema,
  /**
   * ⚠️ 这一段**必须**在 schema 里,不能只有 TS 类型。
   *
   * `z.object` 默认 strip 未知键,而 `plugins/framework.ts` 存的是 `parsed.data` 而不是作者
   * 写的原字面量 —— schema 里少一个键,那个字段就在运行时**静默消失**:tsc 不红、测试不红、
   * 源码里明明写着,`plugin.capabilities.sessionBundle.coexistence` 却恒为 `undefined`。
   * (这条是四个并行 worker 各自独立踩出来的,不是假想。)
   */
  coexistence: z.object({
    pause: deliverySchema(['protocol-cancel', 'interrupt-key', 'process-signal']),
    observability: deliverySchema(['stream-json', 'acp-update', 'event-stream', 'rpc-stream']),
    askUser: deliverySchema(['mcp-elicitation', 'native-tool', 'permission-ask']),
    introspection: deliverySchema(['config-scan', 'running-engine']),
    history: deliverySchema(['jsonl', 'sqlite', 'server']),
    cron: deliverySchema(['local', 'cloud']),
    todo: deliverySchema(['acp-plan', 'structured-event', 'markdown']),
    memory: deliverySchema(['agents-md', 'vendor-file']),
  }).partial().strict().optional(),
  /**
   * ⚠️ 同 `coexistence`:少了这一条,字段会被 zod **静默** strip 掉 —— 源码里明明写着,
   * `plugin.capabilities.sessionBundle.sessionTuiInterrupt` 却恒为 `undefined`,tsc 与测试全绿。
   */
  sessionTuiInterrupt: sessionTuiInterruptSchema.optional(),
  /** ⚠️ 同上:少了这一条,`sessionTuiQuestionAnswer` 会被 zod 静默剥掉,提问卡就永远只能「去终端答」。 */
  sessionTuiQuestionAnswer: sessionTuiQuestionAnswerSchema.optional(),
  /** ⚠️ 同上:少了这一条,`configRoot` 会被 zod 静默剥掉,独立 home 会**静默**退回用户那份。 */
  configRoot: agentConfigRootSchema.optional(),
  /** ⚠️ 同上:少了这一条,`nativeHome` 会被 zod 静默剥掉,读记录的宿主就找不到这一家的配置根。 */
  nativeHome: z.object({ envVar: z.string().min(1), userPath: z.string().min(1), evidence: z.string().min(1) }).strict().optional(),
  /** ⚠️ 同上:少了这一条,`skills` 会被 zod 静默剥掉,技能目录就只剩各处自己猜。 */
  skills: z.object({
    configRoot: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))).optional(),
    home: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))).optional(),
    project: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))),
    builtIn: z.array(z.string().min(1).refine((path) => !path.startsWith('/') && !path.split('/').includes('..'))).optional(),
    evidence: z.string().min(1),
  }).strict().optional(),
  /** ⚠️ 同上:少了这一条,`shellEnv` 会被 zod 静默剥掉,这一家的变量就到不了它的进程。 */
  shellEnv: z.object({
    passThrough: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).optional(),
    denied: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).optional(),
  }).strict().optional(),
  /** ⚠️ 同上:少了这一条,`platform` 会被 zod 静默剥掉(而它是必答字段)。 */
  customModel: z.object({
    modelOptional: z.literal(true).optional(),
    convertFrom: z.array(z.enum(['anthropic-messages', 'openai-responses', 'openai-chat-completions', 'gemini-generate-content'])).min(1).optional(),
    evidence: z.string().min(1),
  }).strict().optional(),
  platform: harnessPlatformSchema,
  /**
   * ⚠️ 同上:少了这一条,`mcpToggle` 会被 zod **静默剥掉** —— 而症状极具迷惑性:
   * descriptor 上明明声明了方言,`/mcp` 面板却把这家判成「咕咕还没有办法关」并置灰所有开关。
   * 也就是**一个正确的实现被自己的校验层否掉**,tsc 与单测全绿。
   * (2026-09-07 实撞:opencode 声明了 `config-content-enabled`,产品面板仍显示「还没有办法」。)
   */
  mcpToggle: z
    .object({
      dialect: z.enum(['config-content-enabled', 'config-arg-enabled', 'disallowed-tools']),
      configArgPrefix: z.string().optional(),
      // ⚠️ 同上:少了这一行,`granularity` 会被 zod **静默剥掉** —— 症状是
      //    claude 的面板渲染成 N 个开关,而用户关掉一台会连带关掉另外几台,且没有任何提示。
      granularity: z.enum(['per-server', 'all-or-none']).optional(),
    })
    .optional(),
  /** ⚠️ 同上:少了这一条,`selfUpdate` 会被 zod 静默剥掉,宿主读到 undefined,会话照旧自更新。 */
  selfUpdate: harnessSelfUpdateControlSchema.optional(),
  /** Same as above: not in the schema = stripped by zod, and the vendor keeps receiving data. */
  vendorDataOff: z.object({
    env: z.record(z.string().min(1), z.string()).refine((env) => Object.keys(env).length > 0, {
      message: 'vendorDataOff must name at least one variable',
    }),
    evidence: citedEvidenceSchema('vendor-data'),
  }).strict().optional(),
  projectConfigDisableEnv: z.string().min(1).optional(),
  /**
   * 必答项 —— ❌ **不给** `.optional()`：没有默认值就是这条规则的全部力气所在（#4834）。
   * ⚠️ 同上:漏进 schema 会被 zod 静默剥掉,于是内核读到 `undefined`、退回「有 configRoot
   *    就算托管」的隐式推导,而 tsc 与测试全绿 —— 那正是本票要根除的形状。
   */
  injectionMode: z.enum(['runtime', 'managed-config-root']),
}).superRefine((descriptor, ctx) => {
  const root = descriptor.configRoot;
  if (root?.envAppends && !root.userPath.split('/').filter(Boolean).at(-1)?.startsWith(root.envAppends)) {
    ctx.addIssue({ code: 'custom', path: ['configRoot', 'envAppends'], message: 'configRoot.userPath must end with the directory envAppends names' });
  }
  // A variable Gugu computes for the child reaches it only through the pass-through list.
  for (const { name } of descriptor.configRoot?.extraEnv ?? []) {
    if (!descriptor.shellEnv?.passThrough?.includes(name)) {
      ctx.addIssue({ code: 'custom', path: ['configRoot', 'extraEnv'], message: `configRoot.extraEnv ${name} must also be in shellEnv.passThrough` });
    }
  }
  // 两个声明不得互相矛盾。建在 schema 上而不是只放考卷里:每一家 definePlugin 的必经之路。
  const managed = descriptor.injectionMode === 'managed-config-root';
  if (managed !== Boolean(descriptor.configRoot)) {
    ctx.addIssue({
      code: 'custom',
      path: ['injectionMode'],
      message: managed
        ? "injectionMode='managed-config-root' 必须同时声明 configRoot —— 托管这一侧要说清托管的是哪一份配置根"
        : "injectionMode='runtime' 不得声明 configRoot —— 托管配置根只属于非运行时注入那一侧(见 product spec)",
    });
  }
  // 中断键的字节要写进 pty —— 没有终端腿就没有 pty,这条声明连去处都没有。
  // 建在 schema 上而不是只放考卷里:它是每一家 definePlugin 的必经之路,漏不掉。
  // 「有没有终端腿」只认 `declaresSessionTuiLeg` 这一处定义:app-server 那类家(codex)的 pty 挂在
  // `sessionpage['tui']` 上、surfaces 里没有独立的 'tui',直接看 surfaces 会把它判成没有 pty。
  if (descriptor.sessionTuiInterrupt && !declaresSessionTuiLeg(descriptor)) {
    ctx.addIssue({
      code: 'custom',
      path: ['sessionTuiInterrupt'],
      message: 'tui interrupt declared without a terminal leg: the bytes have nowhere to go',
    });
  }
  if (descriptor.sessionTuiQuestionAnswer && !declaresSessionTuiLeg(descriptor)) {
    ctx.addIssue({
      code: 'custom',
      path: ['sessionTuiQuestionAnswer'],
      message: 'tui question answer declared without a terminal leg: the keys have nowhere to go',
    });
  }
  for (const surface of Object.keys(descriptor.runtimeCompatibility ?? {})) {
    if (!descriptor.surfaces.includes(surface as HarnessSessionSurface)) {
      ctx.addIssue({
        code: 'custom',
        path: ['runtimeCompatibility', surface],
        message: `Runtime compatibility is declared for undeclared surface '${surface}'`,
      });
    }
  }
  const requiredSessionAcpRuntime = requiredExactRuntimeCompatibility(descriptor, 'acp');
  if (requiredSessionAcpRuntime) {
    const declaredSessionAcpRuntime = descriptor.runtimeCompatibility?.['acp'];
    if (!declaredSessionAcpRuntime || !matchesRuntimeCompatibility(declaredSessionAcpRuntime, requiredSessionAcpRuntime)) {
      ctx.addIssue({
        code: 'custom',
        path: ['runtimeCompatibility', 'acp'],
        message: `acp event-module adapters require a runtime floor of at least ${requiredSessionAcpRuntime.supportedFloor}`,
      });
    }
  }
});

export const sessionBundleCapability = definePluginCapability<ISessionBundleBehavior>()(
  'session-bundle',
  sessionBundleDescriptorSchema,
  undefined,
  {
    requiresBehavior: (descriptor) => descriptor.surfaces.length > 0,
  }
);
