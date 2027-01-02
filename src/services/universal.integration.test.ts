import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearAITelemetry,
  executeRoutedJsonTask,
  getAITelemetrySummary,
} from '../../api/_lib/aiProviderManager.ts';
import { normalizeBriefPayload } from '../../api/_lib/gemini.ts';
import type { CampaignBrief, MediaAsset, SequenceProject } from '../types/clip';
import {
  detectDeviceCapabilities,
  resolveRenderProfileSettings,
  selectExecutionStrategy,
} from './capabilities/deviceCapabilities';
import { buildMasterEDL, validateEDL } from './editing/masterEDL';
import { runAutonomousProduction } from './production/productionOrchestrator';
import { ALL_PRODUCTION_STAGES, STAGE_LABELS } from './production/productionState';
import { critiqueRenderedVideo } from './quality/videoCritic';

function makeBrief(overrides: Partial<CampaignBrief>): CampaignBrief {
  return {
    id: overrides.id ?? 'brief-universal-test',
    title: overrides.title ?? 'Universal Brief',
    version: overrides.version ?? '1.0',
    mode: overrides.mode ?? 'universal',
    createdDate: overrides.createdDate ?? '2027-01-01',
    platform: overrides.platform ?? 'TikTok / Reels / Shorts',
    objective: overrides.objective ?? '',
    aspectRatio: overrides.aspectRatio ?? '9:16',
    minDuration: overrides.minDuration ?? 10,
    maxDuration: overrides.maxDuration ?? 60,
    maxHookPercent: overrides.maxHookPercent ?? 0,
    allowedPlatforms: ['TikTok', 'Reels', 'Shorts'],
    requiredHashtags: [],
    requiredCta: '',
    optionalScreenLabel: '',
    requireReactionFootage: false,
    requireMixingAsset: false,
    requireBumperEnding: false,
    bumperLabel: '',
    bannedWords: [],
    narratives: [],
    recommendedHooks: [],
    castList: [],
    materialSlots: [],
    rawBrief: overrides.rawBrief ?? '',
    defaultCaptionStyle: 'clean-editorial',
    cpmLabel: '-',
    ...overrides,
  };
}

function makeAsset(id: string, name: string, duration: number, category: MediaAsset['category'] = 'other'): MediaAsset {
  return {
    id,
    name,
    kind: 'video',
    sizeBytes: Math.round(duration * 250_000),
    duration,
    width: 1080,
    height: 1920,
    objectUrl: `blob:test/${id}`,
    file: new File(['x'], name, { type: 'video/mp4' }),
    category,
    createdAt: 1_700_000_000_000,
  };
}

function makeBaseProject(id = 'proj-univ'): SequenceProject {
  return {
    id,
    title: 'Universal Test Project',
    briefId: 'brief-universal-test',
    aspectRatio: '9:16',
    clips: [],
    bgmAssetId: null,
    bgmVolume: 0.2,
    bgmStartOffset: 0,
    bgmDucking: true,
    subtitles: [],
    captionStyle: 'clean-editorial',
    subtitlePositionY: 0.72,
    hookText: '',
    hookStyle: 'glass',
    showHookBanner: true,
    hookDurationSec: 3,
    persistentLabel: '',
    showPersistentLabel: false,
    ctaBannerText: '',
    showCtaEndCard: false,
    ctaEndDurationSec: 3.5,
    suppressOverlaysOnBumper: true,
    watermarkText: '',
    caption: '',
    hashtags: [],
    selectedNarrative: '',
    createdAt: 1_700_000_000_000,
  };
}

test('STAGE_LABELS assigns strictly unique Engine 01 through Engine 10 numbering without duplicate Engine 06', () => {
  const labels = ALL_PRODUCTION_STAGES.map((k) => STAGE_LABELS[k]);
  const engine06Count = labels.filter((l) => l.includes('Engine 06')).length;
  assert.equal(engine06Count, 1, 'Engine 06 must appear exactly once');
  const uniqueLabels = new Set(labels);
  assert.equal(uniqueLabels.size, labels.length, 'Every stage label must be unique');
  for (let n = 1; n <= 9; n++) {
    const tag = `Engine 0${n}`;
    assert.ok(labels.some((l) => l.includes(tag)), `Missing ${tag} in STAGE_LABELS`);
  }
  assert.ok(labels.some((l) => l.includes('Engine 10')), 'Missing Engine 10 in STAGE_LABELS');
});

test('normalizeBriefPayload defaults maxHookPercent to 0 (no forced 40% cap)', () => {
  const normalized = normalizeBriefPayload({
    title: 'Podcast Ep 1',
    mode: 'podcast',
    minDuration: 15,
    maxDuration: 60,
  });
  assert.equal(normalized.maxHookPercent, 0);
});

test('aiProviderManager routes tasks, falls back on invalid JSON, and records honest telemetry', async () => {
  clearAITelemetry();
  let calls = 0;
  const result = await executeRoutedJsonTask<{ ok: boolean; answer: string }>({
    task: 'vision_scene_analysis',
    systemInstruction: 'test',
    input: 'test input payload',
    responseFormat: {
      type: 'text',
      mime_type: 'application/json',
      schema: { type: 'object' },
    },
    invokeModel: async () => {
      calls++;
      if (calls === 1) return 'NOT VALID JSON {{{';
      return JSON.stringify({ ok: true, answer: 'recovered' });
    },
  });

  assert.equal(result.data.ok, true);
  assert.equal(result.aiMeta.usedFallback, true);
  assert.equal(result.aiMeta.attempts, 2);
  const summary = getAITelemetrySummary();
  assert.equal(summary.totalCalls, 1);
  assert.equal(summary.fallbackCalls, 1);
  assert.equal(summary.succeededCalls, 1);
});

test('aiProviderManager short-circuits immediately on auth errors without wasting fallback calls', async () => {
  clearAITelemetry();
  let calls = 0;
  await assert.rejects(
    () =>
      executeRoutedJsonTask({
        task: 'vision_scene_analysis',
        systemInstruction: 'test',
        input: 'hello',
        responseFormat: {
          type: 'text',
          mime_type: 'application/json',
          schema: { type: 'object' },
        },
        invokeModel: async () => {
          calls++;
          throw new Error('PERMISSION_DENIED 403');
        },
      }),
    /403/
  );
  assert.equal(calls, 1);
});

test('deviceCapabilities detects environment honestly and adapts render profile for low-spec hardware', async () => {
  const report = await detectDeviceCapabilities(true);
  assert.equal(report.environment, 'node');
  assert.equal(report.webCodecsSupported, false);
  assert.equal(report.executionStrategy, 'cloud_ai');

  const hybrid = selectExecutionStrategy({
    aiServerConfigured: true,
    webCodecsSupported: true,
    webGpuSupported: true,
    deviceMemoryGb: 8,
  });
  assert.equal(hybrid.strategy, 'hybrid');

  const localOnly = selectExecutionStrategy({
    aiServerConfigured: false,
    webCodecsSupported: true,
    webGpuSupported: false,
    deviceMemoryGb: 4,
  });
  assert.equal(localOnly.strategy, 'local');

  const constrainedBalanced = resolveRenderProfileSettings('balanced', {
    deviceMemoryGb: 2,
    cpuCores: 2,
    webCodecsSupported: true,
  });
  assert.equal(constrainedBalanced.resolution, 720);
  assert.equal(constrainedBalanced.fps, 30);

  const highCapable = resolveRenderProfileSettings('high', {
    deviceMemoryGb: 8,
    cpuCores: 8,
    webCodecsSupported: true,
  });
  assert.equal(highCapable.resolution, 1080);
  assert.equal(highCapable.fps, 60);
});

test('Universal 7-Genre Test: Podcast, Interview, Webinar, Education, Film, Promo, Event', async () => {
  const genres = [
    {
      name: 'podcast',
      brief: makeBrief({
        title: 'Podcast Bisnis Santai Ep 12',
        mode: 'podcast',
        objective: 'Obrolan panjang tentang cara membangun tim remote yang sehat.',
      }),
      expectedGenre: 'podcast',
      expectedRhythm: 'conversational',
      expectShake: false,
    },
    {
      name: 'interview',
      brief: makeBrief({
        title: 'Wawancara Eksklusif Founder Teknologi',
        mode: 'universal',
        objective: 'Sesi tanya jawab dan interview mendalam dengan narasumber.',
      }),
      expectedGenre: 'interview',
      expectedRhythm: 'conversational',
      expectShake: false,
    },
    {
      name: 'webinar',
      brief: makeBrief({
        title: 'Webinar Strategi Keuangan 2027',
        mode: 'universal',
        objective: 'Seminar online dan presentasi materi perencanaan keuangan pribadi.',
      }),
      expectedGenre: 'webinar',
      expectedRhythm: 'conversational',
      expectShake: false,
    },
    {
      name: 'education',
      brief: makeBrief({
        title: 'Tutorial Edit Video Dasar',
        mode: 'universal',
        objective: 'Tips edukasi dan panduan praktis untuk pemula.',
      }),
      expectedGenre: 'education',
      expectedRhythm: 'conversational',
      expectShake: false,
    },
    {
      name: 'film',
      brief: makeBrief({
        title: 'Cuplikan Film Drama Keluarga',
        mode: 'film',
        objective: 'Rangkum adegan drama emosional dari film pendek independen.',
      }),
      expectedGenre: 'film',
      expectedRhythm: 'cinematic',
      expectShake: false,
    },
    {
      name: 'promo',
      brief: makeBrief({
        title: 'Promosi Kopi Lokal UMKM',
        mode: 'affiliate',
        objective: 'Review produk dan diskon spesial untuk meningkatkan penjualan.',
        requiredCta: 'Pesan lewat link di bio',
      }),
      expectedGenre: 'promo',
      expectedRhythm: 'balanced',
      expectShake: false,
    },
    {
      name: 'event',
      brief: makeBrief({
        title: 'Dokumentasi Event Festival Musik',
        mode: 'universal',
        objective: 'Liputan recap acara dan suasana konser dari pagi sampai malam.',
      }),
      expectedGenre: 'event',
      expectedRhythm: 'tight',
      expectShake: false,
    },
  ];

  const assets = [
    makeAsset('a-1', 'sesi-utama.mp4', 28, 'other'),
    makeAsset('a-2', 'closing-clip.mp4', 12, 'other'),
  ];

  for (const g of genres) {
    const res = await runAutonomousProduction({
      brief: g.brief,
      assets,
      baseProject: makeBaseProject(`proj-${g.name}`),
      aiEnabled: false,
      shouldRender: false,
      qualityProfile: 'balanced',
    });

    assert.equal(res.briefSpec.detectedGenre, g.expectedGenre, `${g.name}: wrong detectedGenre`);
    assert.equal(res.direction.cuttingRhythm, g.expectedRhythm, `${g.name}: wrong cuttingRhythm`);
    assert.equal(res.direction.framingStrategy.cutShake, g.expectShake, `${g.name}: unexpected cutShake`);
    assert.ok(res.briefSpec.constraintTaxonomy, `${g.name}: missing constraintTaxonomy`);
    assert.equal(res.briefSpec.constraints.requireBumperEnding, false, `${g.name}: bumper must NOT be forced`);
    assert.equal(res.briefSpec.constraints.maxHookPercent, 0, `${g.name}: 40% hook cap must NOT be forced`);
    assert.ok(res.storyPlan.selected.aiRationale, `${g.name}: story rationale should be present`);
    assert.ok(res.logs && res.logs.length > 0, `${g.name}: execution logs must be recorded`);
    assert.ok(res.analysisMethodSummary, `${g.name}: honest analysisMethodSummary required`);
  }
});

test('MasterEDL and VideoCritic do NOT enforce bumper-last when requireBumperEnding is false', async () => {
  const brief = makeBrief({
    title: 'Edukasi Tanpa Bumper Wajib',
    mode: 'universal',
    objective: 'Video edukasi singkat tanpa bumper wajib.',
    requireBumperEnding: false,
  });
  const assets = [
    makeAsset('bump-1', 'intro-bumper.mp4', 4, 'bumper'),
    makeAsset('main-1', 'materi.mp4', 20, 'trailer'),
  ];
  const initial = await runAutonomousProduction({
    brief,
    assets,
    baseProject: makeBaseProject('proj-no-bumper'),
    aiEnabled: false,
    shouldRender: false,
  });

  const edl = buildMasterEDL({
    projectId: 'proj-no-bumper',
    spec: initial.briefSpec,
    storyPlan: {
      ...initial.storyPlan,
      selected: {
        ...initial.storyPlan.selected,
        moments: [
          {
            momentId: 'm1',
            assetId: 'bump-1',
            assetName: 'intro-bumper.mp4',
            sourceStart: 0,
            sourceEnd: 4,
            sceneDescription: 'Intro logo',
            transcript: '',
            speakerNames: [],
            visibleSubjects: [],
            actions: [],
            emotions: ['netral'],
            visualContext: 'Logo',
            audioContext: 'Audio',
            narrativeRole: 'bumper',
            relevanceScore: 80,
            hookPotential: 30,
            emotionalIntensity: 20,
            comedicPotential: 10,
            visualQuality: 85,
            energy: 2,
            confidence: 0.8,
            isVerifiedFact: true,
            provenance: 'deterministic',
          },
          {
            momentId: 'm2',
            assetId: 'main-1',
            assetName: 'materi.mp4',
            sourceStart: 0,
            sourceEnd: 12,
            sceneDescription: 'Penjelasan inti',
            transcript: 'Ini adalah penjelasan inti yang lengkap.',
            speakerNames: [],
            visibleSubjects: [],
            actions: [],
            emotions: ['informatif'],
            visualContext: 'Presenter',
            audioContext: 'Dialog',
            narrativeRole: 'climax',
            relevanceScore: 95,
            hookPotential: 80,
            emotionalIntensity: 70,
            comedicPotential: 20,
            visualQuality: 90,
            energy: 4,
            confidence: 0.9,
            isVerifiedFact: true,
            provenance: 'deterministic',
          },
        ],
      },
    },
    direction: initial.direction,
    assets,
  });

  // Order must be preserved (bumper stays at index 0 because brief did NOT require bumper ending)
  assert.equal(edl.items[0].category, 'bumper');
  assert.equal(edl.items[1].category, 'trailer');
  const v = validateEDL(edl, assets, initial.briefSpec);
  assert.equal(v.valid, true, `Unexpected validation errors: ${v.errors.join('; ')}`);

  const qc = await critiqueRenderedVideo({
    edl,
    spec: initial.briefSpec,
    renderResult: null,
    revisionIndex: 0,
  });
  assert.equal(qc.scores.mandatoryPassed, true);
  assert.ok(qc.scores.creativeBreakdown.ending >= 80, 'Ending score should not be penalized for non-bumper educational clips');
});

test('startFromStage reuses cached brief, media, and semantic analysis without re-calling AI parsers', async () => {
  let parseCalls = 0;
  let scanCalls = 0;
  const brief = makeBrief({
    title: 'Podcast Caching Test',
    mode: 'podcast',
    rawBrief: 'Buat klip podcast durasi 10 sampai 40 detik yang jelas dan ringkas.',
  });
  const assets = [makeAsset('c-1', 'podcast.mp4', 24, 'other')];

  const firstRun = await runAutonomousProduction({
    brief,
    assets,
    baseProject: makeBaseProject('proj-cache'),
    aiEnabled: true,
    shouldRender: false,
    adapters: {
      parseBriefWithAi: async () => {
        parseCalls++;
        return { title: 'Podcast Caching Test' };
      },
      scanAssetsBatch: async () => {
        scanCalls++;
        return {
          suggestedHook: 'Satu kebiasaan kecil ubah tim',
          storyArc: 'Hook → Konteks → Kesimpulan',
          cueSheet: [
            {
              id: 'c1',
              assetId: 'c-1',
              assetName: 'podcast.mp4',
              startTime: 2,
              endTime: 16,
              role: 'hook',
              label: 'Poin Utama',
              reason: 'Kalimat pembuka padat',
              energy: 4,
              zoom: 1.05,
            },
          ],
        };
      },
    },
  });

  assert.equal(parseCalls, 1);
  assert.equal(scanCalls, 1);

  const rerun = await runAutonomousProduction({
    brief,
    assets,
    baseProject: makeBaseProject('proj-cache'),
    aiEnabled: true,
    shouldRender: false,
    startFromStage: 'planning_story',
    previousResult: firstRun,
    adapters: {
      parseBriefWithAi: async () => {
        parseCalls++;
        return {};
      },
      scanAssetsBatch: async () => {
        scanCalls++;
        return {};
      },
    },
  });

  assert.equal(parseCalls, 1, 'Cached rerun must not re-parse brief');
  assert.equal(scanCalls, 1, 'Cached rerun must not re-scan media');
  assert.equal(rerun.job.timings.parsing_brief.status, 'skipped');
  assert.equal(rerun.job.timings.analyzing_assets.status, 'skipped');
  assert.equal(rerun.job.timings.understanding_scenes.status, 'skipped');
});
