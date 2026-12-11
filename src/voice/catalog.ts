import type { TemplateVoiceProfile, VoiceProviderId } from './profile.ts';

/**
 * Template voices offered by default (Z12 Voice v1.4 draft, §2.3).
 *
 * verified: false means the voice name comes from Azure's public catalog as we know it and has
 * NOT been confirmed against a live Speech resource yet. GET /api/voice/azure/voices returns the
 * real list for the configured region; flip the flag only after that check. Dialect quality is
 * untested until real speakers of each dialect have listened (mandatory before any sale).
 */
export interface CatalogVoice {
  id: string;
  provider: VoiceProviderId;
  providerVoiceId: string;
  locale: string;
  gender: 'female' | 'male';
  label: string;
  verified: boolean;
}

export const AZURE_TEMPLATE_VOICES: readonly CatalogVoice[] = [
  { id: 'azure:ar-MA-MounaNeural', provider: 'azure', providerVoiceId: 'ar-MA-MounaNeural', locale: 'ar-MA', gender: 'female', label: 'Mouna — arabe marocain (darija)', verified: false },
  { id: 'azure:ar-MA-JamalNeural', provider: 'azure', providerVoiceId: 'ar-MA-JamalNeural', locale: 'ar-MA', gender: 'male', label: 'Jamal — arabe marocain (darija)', verified: false },
  { id: 'azure:ar-SA-ZariyahNeural', provider: 'azure', providerVoiceId: 'ar-SA-ZariyahNeural', locale: 'ar-SA', gender: 'female', label: 'Zariyah — arabe saoudien', verified: false },
  { id: 'azure:ar-SA-HamedNeural', provider: 'azure', providerVoiceId: 'ar-SA-HamedNeural', locale: 'ar-SA', gender: 'male', label: 'Hamed — arabe saoudien', verified: false },
  { id: 'azure:ar-AE-FatimaNeural', provider: 'azure', providerVoiceId: 'ar-AE-FatimaNeural', locale: 'ar-AE', gender: 'female', label: 'Fatima — arabe émirati', verified: false },
  { id: 'azure:ar-AE-HamdanNeural', provider: 'azure', providerVoiceId: 'ar-AE-HamdanNeural', locale: 'ar-AE', gender: 'male', label: 'Hamdan — arabe émirati', verified: false },
  { id: 'azure:fr-CA-SylvieNeural', provider: 'azure', providerVoiceId: 'fr-CA-SylvieNeural', locale: 'fr-CA', gender: 'female', label: 'Sylvie — français canadien', verified: false },
  { id: 'azure:fr-CA-AntoineNeural', provider: 'azure', providerVoiceId: 'fr-CA-AntoineNeural', locale: 'fr-CA', gender: 'male', label: 'Antoine — français canadien', verified: false },
  { id: 'azure:en-US-JennyNeural', provider: 'azure', providerVoiceId: 'en-US-JennyNeural', locale: 'en-US', gender: 'female', label: 'Jenny — anglais américain', verified: false },
  { id: 'azure:en-US-GuyNeural', provider: 'azure', providerVoiceId: 'en-US-GuyNeural', locale: 'en-US', gender: 'male', label: 'Guy — anglais américain', verified: false },
];

export function findCatalogVoice(provider: VoiceProviderId, providerVoiceId: string): CatalogVoice | undefined {
  return AZURE_TEMPLATE_VOICES.find(v => v.provider === provider && v.providerVoiceId === providerVoiceId);
}

/** Default template profile for a new assistant: first catalog voice of the locale. */
export function defaultTemplateProfile(id: string, assistantName: string, locale: string): TemplateVoiceProfile | undefined {
  const voice = AZURE_TEMPLATE_VOICES.find(v => v.locale === locale);
  if (!voice) return undefined;
  return { id, assistantName, locale, kind: 'template', provider: voice.provider, providerVoiceId: voice.providerVoiceId };
}
