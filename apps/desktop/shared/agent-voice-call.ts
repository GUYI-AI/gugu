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

export type VoiceCallRequest = { type: 'available' }
  | { type: 'state'; sessionId: string; id: string; active: boolean }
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
  | { type: 'upload'; id: string; offset: number; chunk: string }
  | { type: 'recognize'; id: string; length: number }

export const realtimeVoiceChannel = 'agentVoiceCall.realtime'
export const realtimeVoiceEvents = 'agentVoiceCall.realtime.event'
export type RealtimeVoiceCommand =
  | { type: 'available' }
  | { type: 'start'; id: string; preferences: VoiceCallPreferences }
  | { type: 'audio'; id: string; pcm: Uint8Array }
  | { type: 'mute'; id: string; muted: boolean }
  | { type: 'cancel-response'; id: string }
  | { type: 'result'; id: string; callId: string; output: string }
  | { type: 'context'; id: string; task: string; output: string }
  | { type: 'speak-report'; id: string; attemptId: string; task: string; output: string }
  | { type: 'cancel-report'; id: string; attemptId: string }
  | { type: 'close'; id: string }
export type RealtimeVoiceEvent =
  | { type: 'report-audio'; attemptId: string; pcm: Uint8Array }
  | { type: 'report-end' | 'report-failed'; attemptId: string }
  | { type: 'audio'; pcm: Uint8Array }
  | { type: 'speech-start' | 'speech-end' | 'audio-end' | 'interrupt' | 'closed' }
  | { type: 'tool'; callId: string; name: string; args: unknown }
