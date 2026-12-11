/**
 * Voice profile schema (Z12 Voice v1.4 draft, §2.3).
 *
 * One assistant per client, each with its own voice profile. The same shape is meant to be
 * shared with the Humanoïde Optique repo (persona / locale / voice), so keep field names stable.
 *
 * Kinds:
 * - "template": a stock neural voice from a provider catalog. Default for every assistant.
 * - "cloned":   a real cloned voice (e.g. Azure Custom Neural Voice). Premium, disabled by
 *               default, and only valid with a recorded consent of the person whose voice it is.
 * - "simulated": the legacy studio "clones": a template voice with pitch/rate tweaks. Not a clone.
 *
 * This file has no Node or browser dependency so both the UI and the server can import it.
 */

export type VoiceProviderId = 'azure' | 'gemini';

export type VoiceProfileKind = 'template' | 'cloned' | 'simulated';

/** Relative prosody. 1 = provider default. */
export interface Prosody {
  rate?: number;
  pitch?: number;
}

/**
 * Consent of the person whose voice is cloned (Loi 25: a voice is biometric data).
 * The recording itself is stored elsewhere; evidenceRef points to it.
 */
export interface VoiceConsentRecord {
  subjectName: string;
  /** ISO 8601 date-time when the consent was recorded. */
  recordedAt: string;
  /** Where the consent evidence lives (storage key or URI), never the audio itself. */
  evidenceRef: string;
  /** Who collected the consent (client contact or operator). */
  collectedBy: string;
  scope: 'voice-clone';
  /** ISO 8601 date-time; once set the cloned voice must no longer be used. */
  revokedAt?: string;
}

interface VoiceProfileBase {
  id: string;
  /** The assistant keeps its own name; it never presents itself as the cloned person. */
  assistantName: string;
  /** BCP 47 locale, e.g. ar-MA, ar-SA, ar-AE, fr-CA, en-US. */
  locale: string;
  provider: VoiceProviderId;
  /** Provider voice name, e.g. ar-MA-MounaNeural, or a Gemini prebuilt voice name. */
  providerVoiceId: string;
  prosody?: Prosody;
}

export interface TemplateVoiceProfile extends VoiceProfileBase {
  kind: 'template';
}

export interface SimulatedVoiceProfile extends VoiceProfileBase {
  kind: 'simulated';
}

export interface ClonedVoiceProfile extends VoiceProfileBase {
  kind: 'cloned';
  consent: VoiceConsentRecord;
  /** Azure Custom Neural Voice deployment id (sent as ?deploymentId=). */
  deploymentId: string;
}

export type VoiceProfile = TemplateVoiceProfile | SimulatedVoiceProfile | ClonedVoiceProfile;

export interface ValidationOptions {
  /** Real cloning is a premium option, off unless explicitly enabled. */
  cloningEnabled?: boolean;
  /** Clock injection for tests. */
  now?: Date;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const LOCALE_RE = /^[a-z]{2,3}(-[A-Z]{2}|-[A-Za-z]{3,4})?$/;
const PROVIDERS: readonly VoiceProviderId[] = ['azure', 'gemini'];
const KINDS: readonly VoiceProfileKind[] = ['template', 'cloned', 'simulated'];

const isNonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const isIsoDate = (value: unknown): value is string => isNonEmpty(value) && !Number.isNaN(Date.parse(value));

function checkProsody(prosody: unknown, errors: string[]) {
  if (prosody === undefined) return;
  if (typeof prosody !== 'object' || prosody === null) {
    errors.push('prosody must be an object');
    return;
  }
  for (const key of ['rate', 'pitch'] as const) {
    const value = (prosody as Prosody)[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.5 || value > 2) {
      errors.push(`prosody.${key} must be a number between 0.5 and 2`);
    }
  }
}

/** Checks a profile coming from config, storage or an HTTP body. Never throws. */
export function validateVoiceProfile(input: unknown, options: ValidationOptions = {}): ValidationResult {
  const errors: string[] = [];
  if (typeof input !== 'object' || input === null) {
    return { ok: false, errors: ['profile must be an object'] };
  }
  const profile = input as Partial<ClonedVoiceProfile> & { kind?: unknown; provider?: unknown };

  if (!isNonEmpty(profile.id)) errors.push('id is required');
  if (!isNonEmpty(profile.assistantName)) errors.push('assistantName is required');
  if (!isNonEmpty(profile.locale) || !LOCALE_RE.test(profile.locale)) errors.push('locale must be a BCP 47 code such as ar-MA');
  if (!PROVIDERS.includes(profile.provider as VoiceProviderId)) errors.push('provider must be azure or gemini');
  if (!isNonEmpty(profile.providerVoiceId)) errors.push('providerVoiceId is required');
  if (!KINDS.includes(profile.kind as VoiceProfileKind)) errors.push('kind must be template, cloned or simulated');
  checkProsody(profile.prosody, errors);

  if (profile.kind === 'cloned') {
    if (!options.cloningEnabled) errors.push('voice cloning is disabled (premium option, ENABLE_VOICE_CLONING)');
    if (profile.provider !== 'azure') errors.push('cloned voices are only supported through Azure Custom Neural Voice');
    if (!isNonEmpty(profile.deploymentId)) errors.push('deploymentId is required for a cloned voice');

    const consent = profile.consent;
    if (!consent || typeof consent !== 'object') {
      errors.push('consent record is required for a cloned voice');
    } else {
      if (!isNonEmpty(consent.subjectName)) errors.push('consent.subjectName is required');
      if (!isIsoDate(consent.recordedAt)) errors.push('consent.recordedAt must be an ISO date');
      else if (Date.parse(consent.recordedAt) > (options.now ?? new Date()).getTime()) errors.push('consent.recordedAt is in the future');
      if (!isNonEmpty(consent.evidenceRef)) errors.push('consent.evidenceRef is required');
      if (!isNonEmpty(consent.collectedBy)) errors.push('consent.collectedBy is required');
      if (consent.scope !== 'voice-clone') errors.push('consent.scope must be voice-clone');
      if (consent.revokedAt !== undefined) {
        if (!isIsoDate(consent.revokedAt)) errors.push('consent.revokedAt must be an ISO date');
        else if (Date.parse(consent.revokedAt) <= (options.now ?? new Date()).getTime()) errors.push('consent has been revoked');
      }
      if (isNonEmpty(consent.subjectName) && isNonEmpty(profile.assistantName)
        && consent.subjectName.trim().toLowerCase() === profile.assistantName.trim().toLowerCase()) {
        errors.push('assistantName must differ from the cloned person (the assistant keeps its own name)');
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
