import { Router } from 'express';
import type { Request, Response } from 'express';
import { AZURE_TEMPLATE_VOICES, findCatalogVoice } from '../../src/voice/catalog.ts';
import { validateVoiceProfile } from '../../src/voice/profile.ts';
import type { VoiceProfile, VoiceProviderId } from '../../src/voice/profile.ts';
import type { TtsProvider } from '../../src/voice/provider.ts';
import { VoiceProviderError } from '../../src/voice/provider.ts';
import { createAzureTtsProvider } from './azure-tts.ts';

type Env = Record<string, string | undefined>;

export interface VoiceRouterOptions {
  env?: Env;
  /** Override for tests. */
  providers?: Partial<Record<VoiceProviderId, TtsProvider>>;
}

const cloningEnabled = (env: Env) => env.ENABLE_VOICE_CLONING === 'true';

function sendError(res: Response, error: unknown) {
  if (error instanceof VoiceProviderError) {
    return res.status(error.status).json({ success: false, code: error.code, error: error.message, retryable: error.retryable });
  }
  console.error('voice route error:', error instanceof Error ? error.name : 'unknown');
  return res.status(500).json({ success: false, code: 'INTERNAL', error: 'Erreur interne de synthèse.' });
}

/**
 * Routes mounted under /api/voice:
 *   GET  /catalog        template voices + which providers are configured (no secrets)
 *   POST /validate       { profile } -> validation result
 *   POST /synthesize     { text, profile } -> WAV audio from the profile's provider
 *   GET  /azure/voices   real voice list of the configured Azure region (to confirm the catalog)
 *
 * Gemini profiles keep using the existing /api/tts route; this router does not replace it.
 */
export function createVoiceRouter(options: VoiceRouterOptions = {}): Router {
  const env = options.env ?? process.env;
  const azure = createAzureTtsProvider(env);
  const providers: Partial<Record<VoiceProviderId, TtsProvider>> = { azure, ...options.providers };
  const router = Router();

  router.get('/catalog', (_req: Request, res: Response) => {
    res.json({
      success: true,
      voices: AZURE_TEMPLATE_VOICES,
      providers: {
        azure: { configured: Boolean(providers.azure?.isConfigured()) },
        gemini: { configured: Boolean(env.GEMINI_API_KEY), route: '/api/tts' },
      },
      cloningEnabled: cloningEnabled(env),
    });
  });

  router.post('/validate', (req: Request, res: Response) => {
    const result = validateVoiceProfile(req.body?.profile, { cloningEnabled: cloningEnabled(env) });
    res.status(result.ok ? 200 : 422).json({ success: result.ok, errors: result.errors });
  });

  router.post('/synthesize', async (req: Request, res: Response) => {
    try {
      const { text, profile } = req.body ?? {};
      if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json({ success: false, code: 'TEXT_REQUIRED', error: 'Le texte est requis.' });
      }
      const check = validateVoiceProfile(profile, { cloningEnabled: cloningEnabled(env) });
      if (!check.ok) return res.status(422).json({ success: false, code: 'PROFILE_INVALID', errors: check.errors });
      const voiceProfile = profile as VoiceProfile;

      if (voiceProfile.provider === 'gemini') {
        return res.status(400).json({ success: false, code: 'USE_TTS_ROUTE', error: 'Les profils Gemini passent par /api/tts.' });
      }
      if (voiceProfile.kind !== 'cloned' && !findCatalogVoice(voiceProfile.provider, voiceProfile.providerVoiceId)) {
        return res.status(422).json({ success: false, code: 'VOICE_NOT_IN_CATALOG', error: 'Voix absente du catalogue.' });
      }
      const provider = providers[voiceProfile.provider];
      if (!provider || !provider.isConfigured()) {
        return res.status(503).json({ success: false, code: 'PROVIDER_NOT_CONFIGURED', error: `Fournisseur ${voiceProfile.provider} non configuré.` });
      }

      const result = await provider.synthesize({ text, profile: voiceProfile });
      const audioBase64 = Buffer.from(result.audio.data).toString('base64');
      res.json({
        success: true,
        audioBase64,
        audioUrl: `data:${result.audio.mimeType};base64,${audioBase64}`,
        mimeType: result.audio.mimeType,
        sampleRateHz: result.audio.sampleRateHz,
        channels: result.audio.channels,
        provider: result.provider,
        voiceUsed: result.voiceId,
        profileKind: voiceProfile.kind,
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  router.get('/azure/voices', async (_req: Request, res: Response) => {
    try {
      const voices = await azure.listVoices();
      const wanted = new Set(['ar-MA', 'ar-SA', 'ar-AE', 'fr-CA', 'en-US']);
      const relevant = voices.filter((v: any) => v && wanted.has(v.Locale)).map((v: any) => ({
        shortName: v.ShortName, locale: v.Locale, gender: v.Gender, voiceType: v.VoiceType,
      }));
      const available = new Set(relevant.map(v => v.shortName));
      res.json({
        success: true,
        voices: relevant,
        catalogCheck: AZURE_TEMPLATE_VOICES.map(v => ({ id: v.id, availableInRegion: available.has(v.providerVoiceId) })),
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  return router;
}
