/**
 * The models the client names itself, per region. The mainland China build offers only domestic platform
 * models; which models exist and where they are served is the backend's list, not this table.
 */
import { CN_BUILD } from './region';

export type RegionModels = {
  /** A new platform conversation starts on the harness's entry; `freeModel` when the account cannot use that one. */
  defaultModel: Readonly<Record<string, string>>;
  freeModel: string;
  /** Segmented voice input: the model, who receives the audio (asked once per recipient), and the connection warm-up. */
  voiceInput: { model: string; recipient: string; warmUp: boolean };
  /** The `transcribe_audio` tool; null = not offered. */
  fileTranscribe: { plain: string; speakers: string } | null;
  /** "Approve for me": a second model reviews what the agent asks to do. */
  autoReview: boolean;
};

const GLOBAL: RegionModels = {
  defaultModel: { claude: 'deepseek-v4.1-flash', codex: 'gpt-6-luna' },
  freeModel: 'gpt-6-luna',
  voiceInput: { model: 'gpt-transcribe', recipient: 'openai', warmUp: true },
  fileTranscribe: { plain: 'gpt-transcribe', speakers: 'gpt-4o-transcribe-diarize' },
  autoReview: true,
};

const CN: RegionModels = {
  defaultModel: { claude: 'deepseek-v4.1-flash', codex: 'glm-5.3-flash' },
  freeModel: 'deepseek-v4.1-flash',
  voiceInput: { model: 'glm-asr-2512', recipient: 'zhipu', warmUp: false },
  fileTranscribe: null,
  autoReview: false,
};

export const REGION_MODELS: RegionModels = CN_BUILD ? CN : GLOBAL;

/** A harness's permission modes as this build offers them: without the reviewed one where review is off. */
export function regionPermissionModes<T extends object>(modes: T): T {
  if (REGION_MODELS.autoReview) return modes;
  const offered: Record<string, unknown> = { ...(modes as Record<string, unknown>) };
  delete offered['ai-review'];
  return offered as T;
}
