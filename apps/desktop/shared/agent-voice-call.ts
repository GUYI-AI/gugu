export const voiceCallChannel = 'agentVoiceCall.request'
export const voiceCallAudioChannel = 'agentVoiceCall.audio'

export const voiceCallSpeakers = {
  xiaohe: 'zh_female_xiaohe_uranus_bigtts',
  vivi: 'zh_female_vv_uranus_bigtts',
  yunzhou: 'zh_male_m191_uranus_bigtts',
  xiaotian: 'zh_male_taocheng_uranus_bigtts',
} as const

export interface VoiceCallPreferences {
  speaker: keyof typeof voiceCallSpeakers | 'default'
  rate: number
}

/** Whether this person can start an ordinary call now; `reason` is the service's own code when not. */
export type VoiceCallOffer = { available: boolean; reason: string | null }

export type VoiceCallRequest = { type: 'available' }
  | { type: 'state'; sessionId: string; id: string; active: boolean; busy?: boolean; prompt?: string }
  | { type: 'transcribe'; id: string; wavBase64: string }
  | { type: 'synthesize'; id: string; text: string; preferences?: VoiceCallPreferences }
  | { type: 'cancel'; id: string }

export interface VoiceCallAudio {
  id: string
  pcm: Uint8Array
  sampleRate: number
}

export const voiceCallDeviceRpc = 'agentVoiceCall.device'
export const voiceCallDeviceFrame = 'agentVoiceCall.frame'
export const voiceCallChunkSize = 32_000
export const voiceCallMaxWavChars = 640_064
export const voiceCallPcmFrameBytes = 24_000
export const voiceCallMaxPcmBytes = 2_880_000

export type VoiceCallDeviceRequest = Exclude<VoiceCallRequest, { type: 'transcribe' }>
  | { type: 'realtime'; streamId?: string; command: Exclude<RealtimeVoiceCommand, { type: 'audio' }> | { type: 'audio'; id: string; pcm: string } }
  | { type: 'upload'; id: string; offset: number; chunk: string }
  | { type: 'recognize'; id: string; length: number }

export const defaultRealtimeVoicePrompt = `背景：

你当前进入到了Agent的语音通话状态，完全丢弃了之前的历史上下文。你之前与用户的上下文都存在另一个Agent实例里，所以，当你需要之前的上下文时，就可以去问这个Agent实例。你与这个Agent实例的沟通方式就是delegate_task工具，这个Agent实例拥有coding Agent的完整能力。他在完成你派发的任务之后会将结果返回给你。

要求：

1. 能根据当前对话或可靠的已有知识直接回答时，就直接回答。这样快速回应用户，可以提高用户体验。

2. 下发任务之后仍然要保持和用户积极的交流互动。

3. 当任务结果返回来后，你转述给用户的时候要和之前的对话衔接自然。

4. 当你判断到用户想结束通话的时候，你就必须直接挂断电话。`

export const defaultSingleVoicePrompt = '用自然、简洁的口语回复。先用一两句说清结果或进度，详细代码、日志和操作步骤可单独用文字呈现。需要时继续使用工具并遵循当前授权规则。'

export const realtimeVoicePromptMaxLength = 4_000

export const realtimeVoiceChannel = 'agentVoiceCall.realtime'
export const realtimeVoiceEvents = 'agentVoiceCall.realtime.event'
export type RealtimeVoiceCommand =
  | { type: 'available' }
  | { type: 'start'; id: string; preferences: VoiceCallPreferences; instructions?: string; greetOnConnect?: boolean }
  | { type: 'audio'; id: string; pcm: Uint8Array }
  | { type: 'mute'; id: string; muted: boolean }
  | { type: 'cancel-response'; id: string }
  | { type: 'result'; id: string; callId: string; output: string }
  | { type: 'speak-report'; id: string; attemptId: string; task: string; output: string }
  | { type: 'cancel-report'; id: string; attemptId: string }
  | { type: 'close'; id: string }
/** Why a call ended without a hang-up or a fault: a limit, or another call on the same computer. */
export type VoiceCallEnd = 'idleLimit' | 'durationLimit' | 'replaced'
export type RealtimeVoiceEvent =
  | { type: 'report-audio'; attemptId: string; pcm: Uint8Array }
  | { type: 'report-end' | 'report-failed'; attemptId: string }
  | { type: 'audio'; pcm: Uint8Array }
  | { type: 'speech-start' | 'speech-end' | 'audio-end' | 'interrupt' }
  | { type: 'closed'; reason?: VoiceCallEnd }
  | { type: 'tool'; callId: string; name: string; args: unknown }

export const streamingAsrChannel = 'agentVoiceCall.streamingAsr'
