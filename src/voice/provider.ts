import type { VoiceProfile, VoiceProviderId } from './profile.ts';

/**
 * Minimal TTS provider contract. Field names follow the Humanoïde Optique AudioFrame
 * (data, mimeType, sampleRateHz, channels) so audio can move between the two products.
 *
 * Kept deliberately small: v1.3/v1.4 decision 8 puts the full multi-provider layer after P1.
 * This only lets a profile pick Azure next to the existing Gemini path, without removing it.
 */
export interface AudioFrame {
  readonly data: Uint8Array;
  readonly mimeType: string;
  readonly sampleRateHz: number;
  readonly channels: number;
}

export interface TtsRequest {
  text: string;
  profile: VoiceProfile;
  signal?: AbortSignal;
}

export interface TtsResult {
  audio: AudioFrame;
  provider: VoiceProviderId;
  voiceId: string;
}

export interface TtsProvider {
  readonly id: VoiceProviderId;
  /** True when credentials are present. Never exposes them. */
  isConfigured(): boolean;
  synthesize(request: TtsRequest): Promise<TtsResult>;
}

/** Error whose message is safe to return to a client (no key, no provider body). */
export class VoiceProviderError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  constructor(code: string, message: string, status: number, retryable = false) {
    super(message);
    this.name = 'VoiceProviderError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}
