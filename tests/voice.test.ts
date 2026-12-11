import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { validateVoiceProfile } from '../src/voice/profile.ts';
import type { ClonedVoiceProfile, TemplateVoiceProfile } from '../src/voice/profile.ts';
import { AZURE_TEMPLATE_VOICES, defaultTemplateProfile, findCatalogVoice } from '../src/voice/catalog.ts';
import { buildSsml, cleanScript, createAzureTtsProvider, escapeXml } from '../backend/voice/azure-tts.ts';
import { createVoiceRouter } from '../backend/voice/routes.ts';
import { INITIAL_CLONED_VOICES } from '../src/data/voices.ts';

const NOW = new Date('2026-12-11T12:00:00Z');

const template: TemplateVoiceProfile = {
  id: 'client-a', assistantName: 'Nora', locale: 'ar-MA', kind: 'template',
  provider: 'azure', providerVoiceId: 'ar-MA-MounaNeural',
};

const cloned: ClonedVoiceProfile = {
  id: 'client-b', assistantName: 'Nora', locale: 'fr-CA', kind: 'cloned',
  provider: 'azure', providerVoiceId: 'ClientBVoiceNeural', deploymentId: 'dep-123',
  consent: {
    subjectName: 'Samira Haddad', recordedAt: '2026-12-01T10:00:00Z',
    evidenceRef: 'consents/client-b/2026-12-01.wav', collectedBy: 'Zaki', scope: 'voice-clone',
  },
};

/** Minimal valid RIFF/WAVE payload (44-byte header + 4 bytes of PCM). */
function fakeWav(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(48);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  return bytes;
}

test('catalog covers the v1.4 locales and is marked unverified', () => {
  const locales = new Set(AZURE_TEMPLATE_VOICES.map(v => v.locale));
  for (const locale of ['ar-MA', 'ar-SA', 'ar-AE', 'fr-CA', 'en-US']) assert.ok(locales.has(locale), locale);
  assert.ok(AZURE_TEMPLATE_VOICES.every(v => v.provider === 'azure' && v.verified === false));
  assert.equal(new Set(AZURE_TEMPLATE_VOICES.map(v => v.id)).size, AZURE_TEMPLATE_VOICES.length);
  assert.ok(findCatalogVoice('azure', 'ar-AE-FatimaNeural'));
  assert.equal(defaultTemplateProfile('x', 'Nora', 'fr-CA')?.kind, 'template');
  assert.equal(defaultTemplateProfile('x', 'Nora', 'xx-XX'), undefined);
});

test('template profiles validate; bad fields are reported', () => {
  assert.deepEqual(validateVoiceProfile(template), { ok: true, errors: [] });
  const bad = validateVoiceProfile({ ...template, locale: 'darija', provider: 'other', prosody: { rate: 5 } });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some(e => e.startsWith('locale')));
  assert.ok(bad.errors.some(e => e.startsWith('provider')));
  assert.ok(bad.errors.some(e => e.startsWith('prosody.rate')));
  assert.equal(validateVoiceProfile(null).ok, false);
});

test('cloned voices are disabled by default and need a complete, unrevoked consent', () => {
  const off = validateVoiceProfile(cloned, { now: NOW });
  assert.equal(off.ok, false);
  assert.ok(off.errors.some(e => e.includes('disabled')));

  assert.deepEqual(validateVoiceProfile(cloned, { cloningEnabled: true, now: NOW }), { ok: true, errors: [] });

  const noConsent = { ...cloned, consent: undefined };
  assert.ok(validateVoiceProfile(noConsent, { cloningEnabled: true, now: NOW }).errors.some(e => e.includes('consent record')));

  const revoked = { ...cloned, consent: { ...cloned.consent, revokedAt: '2026-12-05T00:00:00Z' } };
  assert.ok(validateVoiceProfile(revoked, { cloningEnabled: true, now: NOW }).errors.includes('consent has been revoked'));

  const future = { ...cloned, consent: { ...cloned.consent, recordedAt: '2027-01-01T00:00:00Z' } };
  assert.ok(validateVoiceProfile(future, { cloningEnabled: true, now: NOW }).errors.includes('consent.recordedAt is in the future'));

  const impersonating = { ...cloned, assistantName: 'Samira Haddad' };
  assert.ok(validateVoiceProfile(impersonating, { cloningEnabled: true, now: NOW }).errors.some(e => e.includes('own name')));

  const gemini = { ...cloned, provider: 'gemini' };
  assert.ok(validateVoiceProfile(gemini, { cloningEnabled: true, now: NOW }).errors.some(e => e.includes('Azure Custom Neural Voice')));
});

test('legacy studio "clones" are labelled as simulated', () => {
  for (const voice of INITIAL_CLONED_VOICES) {
    assert.equal(voice.isSimulated, true, voice.id);
    assert.match(voice.name, /simulé/);
    assert.doesNotMatch(voice.name, /Clone/);
  }
});

test('SSML escapes text and maps prosody', () => {
  assert.equal(escapeXml(`<a & "b" 'c'>`), '&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;');
  assert.equal(cleanScript('Salam [pause 0.5s] [laughs] ça va'), 'Salam ... ça va');
  const ssml = buildSsml('1 < 2 & </voice>', 'ar-MA', 'ar-MA-MounaNeural', { rate: 1.1, pitch: 0.9 });
  assert.ok(ssml.includes('xml:lang="ar-MA"'));
  assert.ok(ssml.includes('<voice name="ar-MA-MounaNeural">'));
  assert.ok(ssml.includes('<prosody rate="10%" pitch="-10%">1 &lt; 2 &amp; &lt;/voice&gt;</prosody>'));
  assert.ok(!buildSsml('hi', 'fr-CA', 'fr-CA-SylvieNeural').includes('<prosody'));
});

test('Azure provider: request shape, Canada region by default, no key leak', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls: Array<{ url: string; init: RequestInit }> = [];

  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init: init! });
    return new Response(fakeWav(), { headers: { 'content-type': 'audio/x-wav' } });
  };

  const provider = createAzureTtsProvider({ AZURE_SPEECH_KEY: 'secret-key' });
  assert.equal(provider.isConfigured(), true);
  const result = await provider.synthesize({ text: 'Salam [pause 1s] cava', profile: template });
  assert.equal(calls[0].url, 'https://canadacentral.tts.speech.microsoft.com/cognitiveservices/v1');
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers['Ocp-Apim-Subscription-Key'], 'secret-key');
  assert.equal(headers['Content-Type'], 'application/ssml+xml');
  assert.equal(headers['X-Microsoft-OutputFormat'], 'riff-24khz-16bit-mono-pcm');
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(String(calls[0].init.body).includes('Salam ... cava'));
  assert.deepEqual(
    { mimeType: result.audio.mimeType, sampleRateHz: result.audio.sampleRateHz, channels: result.audio.channels, provider: result.provider },
    { mimeType: 'audio/wav', sampleRateHz: 24000, channels: 1, provider: 'azure' },
  );

  await createAzureTtsProvider({ AZURE_SPEECH_KEY: 'k', AZURE_SPEECH_REGION: 'eastus' })
    .synthesize({ text: 'hi', profile: { ...cloned } });
  assert.equal(calls[1].url, 'https://eastus.voice.speech.microsoft.com/cognitiveservices/v1?deploymentId=dep-123');

  await assert.rejects(createAzureTtsProvider({ AZURE_SPEECH_KEY: 'k', AZURE_SPEECH_REGION: 'evil.com/x' }).synthesize({ text: 'hi', profile: template }), /Région Azure invalide/);

  globalThis.fetch = async () => new Response('secret-key echoed', { status: 401 });
  await assert.rejects(provider.synthesize({ text: 'hi', profile: template }),
    (e: any) => e.code === 'AZURE_HTTP_ERROR' && !String(e.message).includes('secret'));

  globalThis.fetch = async () => Response.json({ error: 'nope' });
  await assert.rejects(provider.synthesize({ text: 'hi', profile: template }), (e: any) => e.code === 'AZURE_NOT_AUDIO');

  globalThis.fetch = async () => new Response(new Uint8Array(10), { headers: { 'content-type': 'audio/x-wav' } });
  await assert.rejects(provider.synthesize({ text: 'hi', profile: template }), (e: any) => e.code === 'AZURE_EMPTY_AUDIO');

  await assert.rejects(createAzureTtsProvider({}).synthesize({ text: 'hi', profile: template }), (e: any) => e.code === 'AZURE_NOT_CONFIGURED');
  await assert.rejects(provider.synthesize({ text: 'x'.repeat(5001), profile: template }), (e: any) => e.code === 'TEXT_TOO_LONG');
});

async function withServer(env: Record<string, string | undefined>, run: (base: string) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use('/api/voice', createVoiceRouter({ env }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
}

test('HTTP routes: catalog, validation, per-profile synthesis', async t => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const post = (base: string, path: string, body: unknown) => originalFetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

  await withServer({}, async base => {
    const catalog = await (await originalFetch(`${base}/api/voice/catalog`)).json();
    assert.equal(catalog.providers.azure.configured, false);
    assert.equal(catalog.cloningEnabled, false);
    assert.equal(catalog.voices.length, AZURE_TEMPLATE_VOICES.length);

    const notConfigured = await post(base, '/api/voice/synthesize', { text: 'hi', profile: template });
    assert.equal(notConfigured.status, 503);

    const clonedOff = await post(base, '/api/voice/synthesize', { text: 'hi', profile: cloned });
    assert.equal(clonedOff.status, 422);
    assert.ok((await clonedOff.json()).errors.some((e: string) => e.includes('disabled')));
  });

  await withServer({ AZURE_SPEECH_KEY: 'secret-key', ENABLE_VOICE_CLONING: 'true' }, async base => {
    globalThis.fetch = async () => new Response(fakeWav(), { headers: { 'content-type': 'audio/x-wav' } });

    const ok = await post(base, '/api/voice/synthesize', { text: 'Salam', profile: template });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.provider, 'azure');
    assert.equal(body.voiceUsed, 'ar-MA-MounaNeural');
    assert.equal(body.mimeType, 'audio/wav');
    assert.deepEqual([...Buffer.from(body.audioBase64, 'base64')], [...fakeWav()]);
    assert.ok(!JSON.stringify(body).includes('secret-key'));

    assert.equal((await post(base, '/api/voice/synthesize', { text: 'hi', profile: cloned })).status, 200);
    assert.equal((await post(base, '/api/voice/synthesize', { text: 'hi', profile: { ...template, providerVoiceId: 'ar-MA-UnknownNeural' } })).status, 422);
    assert.equal((await post(base, '/api/voice/synthesize', { text: 'hi', profile: { ...template, provider: 'gemini', providerVoiceId: 'Kore' } })).status, 400);
    assert.equal((await post(base, '/api/voice/synthesize', { text: '', profile: template })).status, 400);
    assert.equal((await post(base, '/api/voice/validate', { profile: template })).status, 200);
    assert.equal((await post(base, '/api/voice/validate', { profile: {} })).status, 422);

    globalThis.fetch = async () => new Response('boom secret-key', { status: 500 });
    const failed = await post(base, '/api/voice/synthesize', { text: 'hi', profile: template });
    assert.equal(failed.status, 502);
    const failedBody = await failed.json();
    assert.equal(failedBody.success, false);
    assert.equal(failedBody.retryable, true);
    assert.ok(!JSON.stringify(failedBody).includes('secret'));

    globalThis.fetch = async () => Response.json([
      { ShortName: 'ar-MA-MounaNeural', Locale: 'ar-MA', Gender: 'Female', VoiceType: 'Neural' },
      { ShortName: 'de-DE-KatjaNeural', Locale: 'de-DE', Gender: 'Female', VoiceType: 'Neural' },
    ]);
    const list = await (await originalFetch(`${base}/api/voice/azure/voices`)).json();
    assert.equal(list.voices.length, 1);
    assert.equal(list.catalogCheck.find((c: any) => c.id === 'azure:ar-MA-MounaNeural').availableInRegion, true);
    assert.equal(list.catalogCheck.find((c: any) => c.id === 'azure:ar-AE-FatimaNeural').availableInRegion, false);
  });
});
