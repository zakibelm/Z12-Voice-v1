# Profils de voix (Z12 Voice v1.4, brouillon)

Ce document décrit ce que le code fait aujourd'hui. Le handoff v1.4 est un brouillon ; la v1.3 figée reste canonique tant qu'il n'est pas validé.

## Trois sortes de profils

| `kind` | Ce que c'est | Par défaut |
|---|---|---|
| `template` | Voix neuronale du catalogue (Azure). | Oui, pour chaque assistant |
| `simulated` | Ancien « clone » du studio : une voix modèle Gemini réglée en hauteur et débit. **Ce n'est pas un clone.** | Studio seulement |
| `cloned` | Vraie voix clonée via Azure Custom Neural Voice. | **Désactivé** (`ENABLE_VOICE_CLONING=false`) |

Un profil `cloned` est refusé, même si l'option est activée, sans un consentement complet de la personne clonée :
`subjectName`, `recordedAt` (date ISO, pas dans le futur), `evidenceRef` (où la preuve est rangée), `collectedBy`, `scope: "voice-clone"`, et pas de `revokedAt` passé.
L'assistant garde son propre nom : `assistantName` doit être différent du nom de la personne clonée.
Le client peut changer de voix à tout moment : il suffit de changer `providerVoiceId` (ou `kind`) dans le profil.

Le schéma (`src/voice/profile.ts`) n'a aucune dépendance Node ni navigateur, pour être partagé avec Humanoïde Optique. Le format audio suit l'`AudioFrame` de ce dépôt (`data`, `mimeType`, `sampleRateHz`, `channels`).

## Fournisseurs

- `azure` : `backend/voice/azure-tts.ts`, API REST, sortie WAV 24 kHz mono. Région par défaut `canadacentral`.
- `gemini` : inchangé, toujours servi par `/api/tts`.

Variables : `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`, `ENABLE_VOICE_CLONING`. Les erreurs renvoyées au client ne contiennent jamais la clé ni le corps de réponse du fournisseur.

## Routes (`/api/voice`)

- `GET /catalog` : voix modèles et fournisseurs configurés (sans secret).
- `POST /validate` `{ profile }` : vérifie un profil.
- `POST /synthesize` `{ text, profile }` : audio WAV par le fournisseur du profil.
- `GET /azure/voices` : liste réelle des voix de la région, pour confirmer le catalogue.

## Ce qui n'est pas vérifié

- Les noms de voix du catalogue (`verified: false`) : à confirmer avec `GET /api/voice/azure/voices` et une vraie clé.
- Aucun appel Azure réel n'a été fait ; les tests simulent les réponses.
- Qualité des dialectes (darija, saoudien, émirati) : test obligatoire avec de vrais locuteurs avant toute vente.
- Accès et coût d'Azure Custom Neural Voice.

## Gouvernance

La décision 8 (couche multi-fournisseur après P1) reste en vigueur. L'interface `TtsProvider` est volontairement minimale : elle ajoute Azure à côté de Gemini sans rien retirer. `ENABLE_EXTERNAL_PUBLISH` n'est pas touché.

## Prochains PR (hors de celui-ci)

1. Brancher le choix de profil Azure dans l'interface (Studio VO) et l'export WAV.
2. Gemini Live (parole à parole) pour le canal téléphone, preuve P1 #7'.
3. Ligne VoIP par client via LiveKit (SIP trunk), preuve P1 #8'.
4. Profils par client (tenant) persistés, avec RAG et sessions isolées.
