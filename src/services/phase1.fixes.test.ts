import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_BRIEFS } from '../data/seedData';
import type { CampaignBrief, MediaAsset } from '../types/clip';
import { extractAIMetaFromResponse } from './ai/aiTaskRouter';
import { parseMasterBrief } from './brief/briefIntelligence';
import { buildCreativeDirection } from './director/creativeDirector';
import { snapEndToSafeBoundary } from './editing/boundarySnap';
import { buildMasterEDL, optimizeEDL } from './editing/masterEDL';
import { planAudioTranscriptionChunks } from './media/mediaAnalyzer';
import { buildSemanticAssetIndex } from './media/semanticAssetAnalyzer';
import { buildTranscribeRequestPayload } from './production/productionOrchestrator';
import { planBestStory } from './storytelling/storyIntelligence';
import type { AssetAnalysisResult } from './types';

function makeBrief(overrides: Partial<CampaignBrief> = {}): CampaignBrief {
  return {
    ...INITIAL_BRIEFS[0],
    id: 'brief-p1',
    title: 'Test Brief Fase 1',
    mode: 'podcast',
    minDuration: 10,
    maxDuration: 18,
    maxHookPercent: 25,
    aspectRatio: '9:16',
    requireReactionFootage: false,
    requireBumperEnding: false,
    requireMixingAsset: false,
    requiredHashtags: [],
    requiredCta: 'Follow untuk part 2',
    bannedWords: [],
    castList: [],
    materialSlots: [],
    recommendedHooks: ['Ini momen yang tidak disangka!'],
    rawBrief: 'Buat klip podcast 10-18 detik rasio 9:16.',
    ...overrides,
  };
}

function makeAsset(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: 'asset-1',
    name: 'podcast_ep1.mp4',
    kind: 'video',
    category: 'hook',
    duration: 45,
    width: 1920,
    height: 1080,
    sizeBytes: 10_000_000,
    objectUrl: 'blob:test-1',
    file: new File(['x'], 'podcast_ep1.mp4', { type: 'video/mp4' }),
    createdAt: Date.now(),
    ...overrides,
  };
}

function makeAnalysis(
  asset: MediaAsset,
  transcriptRows: AssetAnalysisResult['transcriptRows'],
  silenceIntervals: Array<{ start: number; end: number }> = []
): AssetAnalysisResult {
  return {
    analysisVersion: 2,
    assetId: asset.id,
    fingerprint: `fp-${asset.id}`,
    name: asset.name,
    kind: asset.kind,
    duration: asset.duration,
    sizeBytes: asset.sizeBytes,
    inferredCategory: asset.category,
    categoryConfidence: 0.9,
    visualSummary: 'Dua pembicara di studio podcast.',
    matchesBrief: true,
    aiOrderRank: 1,
    audio: {
      hasAudio: true,
      speechPresence: 0.8,
      speechSegments: [],
      silenceIntervals,
      estimatedLoudnessDb: -18,
      peakAmplitude: 0.8,
      clippingRatio: 0,
      hasBackgroundMusic: false,
      noiseFloor: -50,
      audioPeaks: [],
    },
    transcriptRows,
    transcriptSource: 'ai',
    analyzedAt: Date.now(),
    provenance: 'ai',
    status: 'analyzed',
  };
}

test('Fase 1 P0-1: buildTranscribeRequestPayload matches /api/analyze-brief subtitleOnly contract & aiMeta extraction', () => {
  const brief = makeBrief();
  const payload = buildTranscribeRequestPayload({
    assetName: 'wawancara.mp4',
    wavBase64: 'UklGRg==',
    mimeType: 'audio/wav',
    durationSec: 42.7,
    brief,
  });

  // Exact keys read by api/_lib/handlers.ts handleAnalyzeBrief
  assert.equal(payload.subtitleOnly, true);
  assert.equal(payload.durationSeconds, 42.7);
  assert.equal(payload.sourceTitle, 'wawancara.mp4');
  assert.equal(payload.audioBase64, 'UklGRg==');
  assert.equal(payload.audioMimeType, 'audio/wav');
  assert.equal(payload.niche, 'podcast');
  assert.equal(payload.brief, brief);
  assert.equal('mode' in payload, false);
  assert.equal('durationSec' in payload, false);
  assert.equal('sourceLabel' in payload, false);

  const rec = extractAIMetaFromResponse(
    {
      modelUsed: 'gemini-helium',
      latencyMs: 1200,
      aiMeta: {
        provider: 'gemini',
        task: 'transcript_extraction',
        modelUsed: 'gemini-helium',
        method: 'audio_transcript',
        latencyMs: 1200,
        usedFallback: false,
      },
    },
    'transcript_extraction',
    'audio_transcript',
    'analyzing_assets'
  );
  assert.ok(rec);
  assert.equal(rec.task, 'transcript_extraction');
  assert.equal(rec.method, 'audio_transcript');
  assert.equal(rec.model, 'gemini-helium');
  assert.equal(rec.usedFallback, false);
});

test('Fase 1 P0-2: planAudioTranscriptionChunks covers >55s videos with overlap and zero gaps', () => {
  const shortChunks = planAudioTranscriptionChunks(32, 45, 0.5, 8);
  assert.equal(shortChunks.length, 1);
  assert.equal(shortChunks[0].start, 0);
  assert.equal(shortChunks[0].end, 32);

  const longChunks = planAudioTranscriptionChunks(180, 45, 0.5, 8);
  assert.ok(longChunks.length >= 4, `Expected >=4 chunks for 180s video, got ${longChunks.length}`);
  assert.equal(longChunks[0].start, 0);
  assert.equal(longChunks[longChunks.length - 1].end, 180);

  for (let i = 1; i < longChunks.length; i++) {
    assert.ok(
      longChunks[i].start < longChunks[i - 1].end,
      `Chunk ${i} should overlap slightly with previous chunk`
    );
    assert.ok(longChunks[i].durationSec <= 45);
  }

  const capped = planAudioTranscriptionChunks(600, 45, 0.5, 4);
  assert.equal(capped.length, 4);
});

test('Fase 1 P0-3: buildSemanticAssetIndex preserves AI confidence and rationale for hybrid provenance', () => {
  const brief = makeBrief();
  const asset = makeAsset();
  const analysis = makeAnalysis(asset, [
    { start: 2, end: 5, text: 'Rahasia terbesar bisnis ini ternyata sederhana.', confidence: 0.9 },
  ]);

  const idx = buildSemanticAssetIndex(
    [asset],
    [analysis],
    [
      {
        id: 'cue-1',
        assetId: asset.id,
        assetName: asset.name,
        startTime: 2,
        endTime: 8,
        role: 'hook',
        label: 'Pernyataan utama',
        reason: '',
        energy: 5,
        zoom: 1.08,
      },
    ],
    brief,
    'hybrid'
  );

  assert.equal(idx.builtWith, 'hybrid');
  const aiMoment = idx.moments.find((m) => m.momentId.startsWith('mom-ai-'));
  assert.ok(aiMoment);
  assert.ok(aiMoment.confidence >= 0.8, `Expected hybrid confidence >= 0.8, got ${aiMoment.confidence}`);
  assert.equal(aiMoment.isVerifiedFact, true);
  assert.ok(
    !(aiMoment.aiRationale ?? '').toLowerCase().includes('puncak energi lokal'),
    'Hybrid AI moment should not fall back to local energy rationale'
  );
});

test('Fase 1 P0-4: snapEndToSafeBoundary avoids chopping inside active speech and prefers sentence endings', () => {
  const rows = [
    { start: 0, end: 4.0, text: 'Jadi begini cerita lengkapnya.' },
    { start: 4.2, end: 8.6, text: 'Waktu itu kami mencoba strategi baru yang gila' },
    { start: 8.7, end: 11.2, text: 'dan hasilnya langsung melonjak tajam.' },
  ];

  // targetEnd = 10.6 lands strictly inside the 3rd sentence (8.7..11.2)
  const snapped = snapEndToSafeBoundary({
    sourceStart: 0,
    targetEnd: 10.6,
    minEnd: 3.0,
    maxEnd: 12.0,
    transcriptRows: rows,
    searchBackSec: 2.2,
    searchForwardSec: 0.9,
  });
  assert.ok(
    snapped >= 11.2 || snapped <= 8.7,
    `Expected trim outside active sentence 8.7..11.2, got ${snapped}`
  );

  // Silence interval should also be picked when transcript is absent
  const snappedSilence = snapEndToSafeBoundary({
    sourceStart: 0,
    targetEnd: 10.1,
    minEnd: 4.0,
    maxEnd: 14.0,
    silenceIntervals: [{ start: 9.4, end: 10.0 }],
  });
  assert.ok(
    snappedSilence >= 9.4 && snappedSilence <= 10.0,
    `Expected snap into silence pause, got ${snappedSilence}`
  );
});

test('Fase 1 P0-4b: optimizeEDL and planBestStory preserve spoken sentence boundaries during budget trim', async () => {
  const brief = makeBrief({
    minDuration: 8,
    maxDuration: 12,
    rawBrief: 'Buat klip podcast 8-12 detik rasio 9:16.',
  });
  const asset = makeAsset({ duration: 30 });
  const transcriptRows = [
    { start: 0.0, end: 3.8, text: 'Ini bagian hook pembuka yang sangat kuat.', confidence: 0.9 },
    { start: 4.0, end: 7.4, text: 'Lalu ini penjelasan inti kedua.', confidence: 0.9 },
    { start: 7.6, end: 11.4, text: 'Dan kalimat ketiga selesai di sini.', confidence: 0.9 },
    { start: 11.6, end: 16.0, text: 'Tambahan panjang yang tidak muat durasi.', confidence: 0.9 },
  ];
  const analysis = makeAnalysis(asset, transcriptRows, [{ start: 11.42, end: 11.58 }]);
  const spec = await parseMasterBrief(brief, { aiEnabled: false, assets: [asset] });
  const idx = buildSemanticAssetIndex(
    [asset],
    [analysis],
    [
      {
        id: 'c1',
        assetId: asset.id,
        assetName: asset.name,
        startTime: 0,
        endTime: 16,
        role: 'setup',
        label: 'Obrolan',
        reason: 'Panjang',
        energy: 4,
        zoom: 1,
      },
    ],
    spec.normalizedBrief,
    'hybrid'
  );
  const plan = planBestStory({
    spec,
    semanticIndex: idx,
    assets: [asset],
    assetAnalyses: [analysis],
    aiOrderedMomentIds: idx.moments.map((m) => m.momentId),
  });
  const direction = buildCreativeDirection(spec, null);
  const edl = optimizeEDL(
    buildMasterEDL({
      projectId: 'p-snap',
      spec,
      storyPlan: plan,
      direction,
      assets: [asset],
    }),
    [asset],
    spec,
    [analysis]
  );

  const mainEnd = edl.items[0].sourceEnd;
  // Must land right near sentence ending 11.48 (NOT mid-sentence inside 7.6..11.4 or 11.6..16.0)
  assert.ok(
    Math.abs(mainEnd - 11.48) <= 0.25,
    `Expected trim to snap cleanly to sentence end ~11.48, got ${mainEnd}`
  );
});

test('Audit: analyzeMaterialReadiness matches numbered clip slots to 1. KLIP MSB.mp4 and 01_opening.mp4', async () => {
  const { analyzeMaterialReadiness } = await import('../utils/briefEngine');
  const brief = makeBrief({
    materialSlots: [
      { category: 'trailer', label: 'Klip 1 (45 detik)', required: true },
      { category: 'trailer', label: 'Klip 2 (30 detik)', required: true },
      { category: 'reaksi', label: 'Video 3 reaksi', required: true },
    ],
  });
  const assets: MediaAsset[] = [
    makeAsset({ id: 'a1', name: '1. KLIP MSB.mp4', duration: 92, category: 'trailer' }),
    makeAsset({ id: 'a2', name: '2. KLIP MSB.mp4', duration: 84, category: 'trailer' }),
    makeAsset({ id: 'a3', name: '03_opening.mp4', duration: 15, category: 'other' }),
  ];
  const readiness = analyzeMaterialReadiness(brief, assets);
  assert.equal(readiness.missingRequired.length, 0, JSON.stringify(readiness.missingRequired));
  assert.equal(readiness.canAutoEdit, true);
});

test('Audit: videoCritic CTA check validates full phrase or >=60% tokens instead of 12-char prefix', async () => {
  const { critiqueRenderedVideo } = await import('./quality/videoCritic');
  const brief = makeBrief({ requiredCta: 'Tonton sekarang di bioskop kesayangan 25 Mei' });
  const asset = makeAsset({ duration: 20 });
  const spec = await parseMasterBrief(brief, { aiEnabled: false, assets: [asset] });
  const analysis = makeAnalysis(asset, [{ start: 0, end: 5, text: 'Halo dunia' }]);
  const idx = buildSemanticAssetIndex(
    [asset],
    [analysis],
    [
      {
        id: 'c1',
        assetId: asset.id,
        assetName: asset.name,
        startTime: 0,
        endTime: 12,
        role: 'hook',
        label: 'Main',
        reason: 'OK',
        energy: 4,
        zoom: 1,
      },
    ],
    spec.normalizedBrief,
    'hybrid'
  );
  const plan = planBestStory({
    spec,
    semanticIndex: idx,
    assets: [asset],
    assetAnalyses: [analysis],
    aiOrderedMomentIds: idx.moments.map((m) => m.momentId),
  });
  const edl = buildMasterEDL({
    projectId: 'p-cta',
    spec,
    storyPlan: plan,
    direction: buildCreativeDirection(spec, null),
    assets: [asset],
  });
  edl.ctaBannerText = 'Tonton sekarang di bioskop kesayangan 25 Mei';
  edl.direction.motionGraphics.showCtaEndCard = true;

  // Fake 12-char prefix ("tonton sekar") MUST fail!
  edl.caption = 'Tonton sekarang yuk!';
  const fakeRes = await critiqueRenderedVideo({
    spec,
    edl,
    renderResult: null,
    revisionIndex: 0,
  });
  assert.ok(
    fakeRes.findings.some((f) => f.issueId === 'qc-cta-missing'),
    'Expected qc-cta-missing for partial 12-char prefix match'
  );

  // Real CTA caption MUST pass CTA check!
  edl.caption = 'Jangan lewatkan! Tonton sekarang di bioskop kesayangan 25 Mei.';
  const realRes = await critiqueRenderedVideo({
    spec,
    edl,
    renderResult: null,
    revisionIndex: 0,
  });
  assert.ok(
    !realRes.findings.some((f) => f.issueId === 'qc-cta-missing'),
    'Did not expect qc-cta-missing when full CTA is present'
  );
});

test('Audit: creativeDirector enforces genre coherence when AI fallback mixes hormozi/whip-zoom/comedy on film', async () => {
  const dramaBrief = makeBrief({
    mode: 'film',
    title: 'Film Drama Keluarga',
    rawBrief: 'Buat klip film drama emosional 15-30 detik rasio 9:16.',
  });
  const dramaSpec = await parseMasterBrief(dramaBrief, { aiEnabled: false });
  const dramaDir = buildCreativeDirection(dramaSpec, {
    viralStylePreset: 'hormozi',
    colorGrade: 'punch',
    transitionStyle: 'whip-zoom',
    sfxPack: 'comedy',
    sfxVolume: 0.7,
    bgmDucking: true,
    showProgressBar: true,
    progressBarColor: '#FF5A1F',
    vignetteIntensity: 0.2,
    letterboxBars: false,
    cutShake: true,
    hookStyle: 'glass',
    hookFont: 'montserrat',
    captionStyle: 'bold-pop',
    subtitleFont: 'montserrat',
    subtitleUppercase: true,
    punchZoom: 1.08,
    hookDurationSec: 3,
    directorNote: 'Test fallback direction',
  });
  assert.equal(dramaDir.styleId, 'cinema-film');
  assert.equal(dramaDir.transitionStrategy, 'crossfade');
  assert.equal(dramaDir.audioStrategy.sfxPack, 'cinema');
  assert.equal(dramaDir.framingStrategy.cutShake, false);
});

test('Audit: executeRoutedJsonTask records fallbackReason when primary model times out', async () => {
  const { executeRoutedJsonTask } = await import('../../api/_lib/aiProviderManager');
  const result = await executeRoutedJsonTask<{ ok: boolean }>({
    task: 'vision_scene_analysis',
    systemInstruction: 'sys',
    input: 'test',
    responseFormat: {
      type: 'text',
      mime_type: 'application/json',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    },
    invokeModel: async ({ model }) => {
      if (model === 'gemini-helium') throw new Error('AI_TIMEOUT');
      return '{"ok":true}';
    },
  });
  assert.equal(result.aiMeta.usedFallback, true);
  assert.equal(result.aiMeta.fallbackReason, 'timeout');
  assert.equal(result.data.ok, true);
});

test('Audit: executeRoutedJsonTask marks 429 rate-limited model on cooldown and skips it on subsequent call', async () => {
  const { executeRoutedJsonTask, clearModelRateLimitCooldowns, isModelRateLimited } = await import(
    '../../api/_lib/aiProviderManager'
  );
  clearModelRateLimitCooldowns();
  let primaryCalls = 0;
  const first = await executeRoutedJsonTask<{ ok: boolean }>({
    task: 'vision_scene_analysis',
    systemInstruction: 'sys',
    input: 'test',
    responseFormat: {
      type: 'text',
      mime_type: 'application/json',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    },
    invokeModel: async ({ model }) => {
      if (model === 'gemini-helium') {
        primaryCalls++;
        throw new Error('429 Rate limit exceeded for model gemini-helium');
      }
      return '{"ok":true}';
    },
  });
  assert.equal(primaryCalls, 1);
  assert.equal(first.aiMeta.usedFallback, true);
  assert.ok(first.aiMeta.fallbackReason?.startsWith('rate_limit:'));
  assert.equal(isModelRateLimited('gemini-helium'), true);

  const second = await executeRoutedJsonTask<{ ok: boolean }>({
    task: 'vision_scene_analysis',
    systemInstruction: 'sys',
    input: 'test',
    responseFormat: {
      type: 'text',
      mime_type: 'application/json',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    },
    invokeModel: async ({ model }) => {
      if (model === 'gemini-helium') {
        primaryCalls++;
        throw new Error('should not be called during cooldown');
      }
      return '{"ok":true}';
    },
  });
  assert.equal(primaryCalls, 1);
  assert.equal(second.aiMeta.usedFallback, true);
  assert.equal(second.aiMeta.fallbackReason, 'rate_limit_cooldown (gemini-helium)');
  clearModelRateLimitCooldowns();
});
