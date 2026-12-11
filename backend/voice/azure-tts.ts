import type { TtsProvider, TtsRequest, TtsResult } from '../../src/voice/provider.ts';
import { VoiceProviderError } from '../../src/voice/provider.ts';

/**
 * Azure Neural TTS over the REST API.
 * Docs: https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech
 *
 * Env only (never in code or responses):
 *   AZURE_SPEECH_KEY     Speech resource key
 *   AZURE_SPEECH_REGION  defaults to canadacentral (data kept in Canada, same as Humanoïde Optique)
 */
export const DEFAULT_AZURE_REGION = 'canadacentral';
export const AZURE_OUTPUT_FORMAT = 'riff-24khz-16bit-mono-pcm';
const SAMPLE_RATE_HZ = 24000;
const MAX_TEXT_CHARS = 5000;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const REGION_RE = /^[a-z0-9]{3,40}$/;

type Env = Record<string, string | undefined>;

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Same cue cleanup as the Gemini route: [pause 0.5s] becomes a short pause, other tags drop. */
export function cleanScript(text: string): string {
  return text
    .replace(/\[pause\s*([0-9.]+)s?\]/gi, '... ')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const pct = (value: number | undefined) => value === undefined ? undefined : `${Math.round((value - 1) * 100)}%`;

export function buildSsml(text: string, locale: string, voiceName: string, prosody?: { rate?: number; pitch?: number }): string {
  const body = escapeXml(text);
  const rate = pct(prosody?.rate);
  const pitch = pct(prosody?.pitch);
  const attrs = [rate && `rate="${rate}"`, pitch && `pitch="${pitch}"`].filter(Boolean).join(' ');
  const inner = attrs ? `<prosody ${attrs}>${body}</prosody>` : body;
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${escapeXml(locale)}">`
    + `<voice name="${escapeXml(voiceName)}">${inner}</voice></speak>`;
}

export function azureRegion(env: Env = process.env): string {
  const region = (env.AZURE_SPEECH_REGION || DEFAULT_AZURE_REGION).trim().toLowerCase();
  if (!REGION_RE.test(region)) throw new VoiceProviderError('AZURE_REGION_INVALID', 'Région Azure invalide.', 500);
  return region;
}

export function createAzureTtsProvider(env: Env = process.env): TtsProvider & { listVoices(signal?: AbortSignal): Promise<unknown[]> } {
  const key = () => env.AZURE_SPEECH_KEY?.trim();

  const request = async (url: string, init: RequestInit, signal?: AbortSignal) => {
    const apiKey = key();
    if (!apiKey) throw new VoiceProviderError('AZURE_NOT_CONFIGURED', 'Azure Speech n’est pas configuré (AZURE_SPEECH_KEY).', 503);
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        redirect: 'error',
        signal: combined,
        headers: { ...(init.headers as Record<string, string>), 'Ocp-Apim-Subscription-Key': apiKey, 'User-Agent': 'z12-voice' },
      });
    } catch {
      throw new VoiceProviderError('AZURE_UNREACHABLE', 'Azure Speech injoignable ou délai dépassé.', 502, true);
    }
    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      // The provider body is not forwarded: it can echo request details.
      throw new VoiceProviderError('AZURE_HTTP_ERROR', `Azure Speech a répondu HTTP ${response.status}.`, 502, retryable);
    }
    return response;
  };

  return {
    id: 'azure',
    isConfigured: () => Boolean(key()),

    async synthesize({ text, profile, signal }: TtsRequest): Promise<TtsResult> {
      if (profile.provider !== 'azure') throw new VoiceProviderError('PROVIDER_MISMATCH', 'Ce profil n’utilise pas Azure.', 400);
      const clean = cleanScript(text);
      if (!clean) throw new VoiceProviderError('TEXT_EMPTY', 'Le texte est vide.', 400);
      if (clean.length > MAX_TEXT_CHARS) throw new VoiceProviderError('TEXT_TOO_LONG', `Texte limité à ${MAX_TEXT_CHARS} caractères.`, 400);

      const region = azureRegion(env);
      const url = profile.kind === 'cloned'
        ? `https://${region}.voice.speech.microsoft.com/cognitiveservices/v1?deploymentId=${encodeURIComponent(profile.deploymentId)}`
        : `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;

      const response = await request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': AZURE_OUTPUT_FORMAT },
        body: buildSsml(clean, profile.locale, profile.providerVoiceId, profile.prosody),
      }, signal);

      const type = response.headers.get('content-type') || '';
      if (!type.startsWith('audio/')) throw new VoiceProviderError('AZURE_NOT_AUDIO', 'Azure Speech n’a pas renvoyé d’audio.', 502);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length <= 44) throw new VoiceProviderError('AZURE_EMPTY_AUDIO', 'Azure Speech a renvoyé un audio vide.', 502);
      if (bytes.length > MAX_AUDIO_BYTES) throw new VoiceProviderError('AZURE_AUDIO_TOO_LARGE', 'Audio Azure trop volumineux.', 502);
      const riff = String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF';
      if (!riff) throw new VoiceProviderError('AZURE_NOT_WAV', 'Audio Azure inattendu (WAV attendu).', 502);

      return {
        audio: { data: bytes, mimeType: 'audio/wav', sampleRateHz: SAMPLE_RATE_HZ, channels: 1 },
        provider: 'azure',
        voiceId: profile.providerVoiceId,
      };
    },

    /** Real voice list of the configured region, used to confirm the catalog. */
    async listVoices(signal?: AbortSignal): Promise<unknown[]> {
      const region = azureRegion(env);
      const response = await request(`https://${region}.tts.speech.microsoft.com/cognitiveservices/voices/list`, { method: 'GET' }, signal);
      const body = await response.json().catch(() => null);
      if (!Array.isArray(body)) throw new VoiceProviderError('AZURE_BAD_VOICE_LIST', 'Liste de voix Azure illisible.', 502);
      return body;
    },
  };
}
