import { CLAUDE_PERMISSION_MODES } from './permission-modes';
import type { SessionConfigOption } from '@agentclientprotocol/sdk';
import { flattenSelectOptions, meetsReviewModeRequirements, meetsReviewModeVersion } from '@gugu/session-core/acp';
import { cliRefusesAutoMode } from '@gugu/session-core/models/auto-review-model';

export const CLAUDE_REVIEWER_MODEL = 'claude-haiku-5-5';

export type ClaudeAutoReviewer = { label: string; kind: 'platform' | 'connection' };

/** Server review ignores the chosen model; pin client review in the protected session document. */
export function claudeReviewSettings(settings: Record<string, unknown>, modelId = CLAUDE_REVIEWER_MODEL): Record<string, unknown> {
  const env = settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env) ? settings.env : {};
  return { ...settings, env: { ...env, CLAUDE_CODE_AUTO_MODE_MODEL: modelId, CLAUDE_CODE_AUTO_MODE_SERVER: '0' } };
}

const isModelSelection = (option: SessionConfigOption): option is Extract<SessionConfigOption, { type: 'select' }> =>
  option.category === 'model' && option.type === 'select';

/**
 * A gateway session (platform / custom connection) whose reviewer the host resolved: the main model only has to be
 * one the CLI runs Auto mode on (anything but Claude 4.5 and older), on a CLI that honours the named reviewer.
 */
// Review compatibility uses the selected host executable's version, excluding the SDK and bridge versions.
function claudeGatewayReviewAvailable(version: string | undefined, model: string | null | undefined): boolean {
  return !!model && meetsReviewModeVersion(CLAUDE_PERMISSION_MODES['ai-review'].reviewRequirements, version) && !cliRefusesAutoMode(model);
}

/** Resolve current or target aliases from the same native model choices. */
function claudeReviewModelAvailable(options: readonly SessionConfigOption[], version: string | undefined, selected: string | null | undefined): boolean {
  const choice = flattenSelectOptions(options.find(isModelSelection)?.options).find(option => option.value === selected);
  // A default/haiku alias needs the model the producer describes, rather than an SDK default.
  const alias = selected?.replace(/\[.*\]$/, '');
  const resolved = ['default', 'haiku', 'sonnet'].some(name => name === alias)
    ? `${choice?.name ?? ''} ${choice?.description ?? ''}`.match(/(?:claude-)?(?:opus|fable|sonnet|haiku)[- ]\d+(?:[- .]\d+)?/i)?.[0]?.replace(/[ .]/g, '-')
    : selected;
  return meetsReviewModeRequirements(CLAUDE_PERMISSION_MODES['ai-review'].reviewRequirements, { cliVersion: version, model: resolved });
}

export type ClaudeReviewVerdict = {
  /** The host's launch-time verdict. Undefined = a native login: the producer's own model rule decides. */
  allowed?: boolean;
  /** Show Auto mode disabled (with `reason`) rather than hiding it. */
  unavailable?: boolean;
  byHaiku?: boolean;
  reviewer?: ClaudeAutoReviewer;
  /** A message key saying why Auto mode is off. */
  reason?: string;
};

/** Whether `model` keeps Auto mode under this connection's verdict (the menu and a model switch use the same rule). */
export function claudeReviewModelAllowed(options: readonly SessionConfigOption[], version: string | undefined, model: string | null | undefined, hostResolved: boolean): boolean {
  return hostResolved ? claudeGatewayReviewAvailable(version, model) : claudeReviewModelAvailable(options, version, model);
}

/** Preserve the producer's mode list, removing auto when either prerequisite is unknown. */
export function claudeReviewConfig(options: readonly SessionConfigOption[], version?: string, verdict: ClaudeReviewVerdict = {}): SessionConfigOption[] {
  const current = options.find(isModelSelection)?.currentValue ?? null;
  const hostResolved = verdict.allowed !== undefined;
  const available = claudeReviewModelAllowed(options, version, current, hostResolved);
  // On a gateway, Claude 4.5 and older stay visible but off, saying so: no reviewer choice would turn them on.
  const refused = hostResolved && !available && cliRefusesAutoMode(current);
  const allowed = available && (verdict.allowed ?? true);
  const unavailable = verdict.unavailable === true || refused;
  const reason = refused ? 'taskConfig.reviewMainModelUnsupported' : verdict.reason;
  // A host verdict that keeps Auto mode off is shown with its reason; a CLI that cannot run it on this model hides it.
  const keep = available ? allowed || unavailable : refused;
  const reviewer = allowed ? verdict.reviewer : undefined;
  const marked = unavailable || verdict.byHaiku || reviewer;
  return options.map(option => option.category === 'mode' && option.type === 'select'
    ? { ...option, options: flattenSelectOptions(option.options).filter(choice => choice.value !== 'auto' || keep).map(choice => choice.value === 'auto' && marked ? { ...choice, _meta: {
      ...choice._meta, 'gugu:auto-review-disabled': !allowed, 'gugu:auto-review-haiku': allowed && verdict.byHaiku === true,
      ...(reviewer ? { 'gugu:auto-reviewer': reviewer } : {}),
      ...(!allowed && reason ? { 'gugu:auto-review-reason': reason } : {}),
    } } : choice) }
    : option);
}
