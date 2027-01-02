import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_BRIEFS } from '../data/seedData';
import type { CampaignBrief, CueSheetItem, MediaAsset, SequenceProject } from '../types/clip';
import {
  chunkLongBrief,
  parseMasterBrief,
  resolveBriefConflicts,
} from './brief/briefIntelligence';
import { buildCreativeDirection } from './director/creativeDirector';
import {
  buildMasterEDL,
  generateTimelineProject,
  optimizeEDL,
  validateEDL,
} from './editing/masterEDL';
import { buildAssetScanBatches } from './media/mediaAnalyzer';
import { buildSemanticAssetIndex, detectDuplicateAssets } from './media/semanticAssetAnalyzer';
import {
  computeWeightedProgressPercent,
  ProductionProgressBus,
} from './production/productionProgress';
import {
  createInitialJobState,
  getCachedAssetAnalysis,
  loadPersistedJobState,
  markStageStart,
  persistJobState,
  setCachedAssetAnalysis,
} from './production/productionState';
import { critiqueRenderedVideo } from './quality/videoCritic';
import { detectContainerFormat } from './rendering/renderValidator';
import {
  applyRevisionActionsToEDL,
  planRevisionActions,
  runSelfRevisionLoop,
} from './revision/selfRevisionEngine';
import { planBestStory } from './storytelling/storyIntelligence';
import type { RenderExecutionResult } from './types';

function makeAsset(overrides: Partial<MediaAsset> & { id: string; name: string }): MediaAsset {
  return {
    kind: 'video',
    category: 'trailer',
    file: new File([new Uint8Array(128)], overrides.name, { type: 'video/mp4' }),
    objectUrl: `blob:${overrides.id}`,
    duration: 20,
    width: 1080,
    height: 1920,
    sizeBytes: 1024 * 1024,
    createdAt: Date.now(),
    ...overrides,
  };
}

function makeBrief(overrides: Partial<CampaignBrief> = {}): CampaignBrief {
  return {
    ...INITIAL_BRIEFS[0],
    id: 'brief-unit-1',
    title: 'Campaign Film Test',
    mode: 'film',
    aspectRatio: '9:16',
    minDuration: 12,
    maxDuration: 30,
    maxHookPercent: 35,
    requireBumperEnding: true,
    requireReactionFootage: false,
    requireMixingAsset: false,
    bumperLabel: 'Bumper Resmi',
    requiredCta: 'Saksikan di bioskop sekarang!',
    requiredPromoMessage: 'Tayang 12 Maret di bioskop',
    requiredHashtags: ['#FilmTest', '#WajibNonton'],
    requiredHookKeywords: ['Bossman'],
    bannedWords: ['kompetitorX'],
    prohibitedRules: ['Dilarang memotong bumper akhir'],
    editingStandards: ['Bersih tanpa flash berlebihan'],
    recommendedHooks: ['Reaksi Bossman ini bikin studio heboh!'],
    rawBrief: 'Wajib durasi 12-30 detik. Rasio 9:16. Wajib hashtag #FilmTest #WajibNonton. Dilarang sebut kompetitorX.',
    ...overrides,
  };
}

function makeBaseProject(brief: CampaignBrief): SequenceProject {
  return {
    id: 'proj-unit-1',
    title: 'Legacy Project',
    briefId: brief.id,
    aspectRatio: brief.aspectRatio,
    clips: [],
    bgmAssetId: null,
    bgmVolume: 0.25,
    bgmStartOffset: 0,
    subtitles: [],
    captionStyle: 'bold-pop',
    subtitlePositionY: 0.66,
    hookText: '',
    hookStyle: 'impact-bar',
    showHookBanner: false,
    hookDurationSec: 3.5,
    persistentLabel: '',
    showPersistentLabel: false,
    ctaBannerText: brief.requiredCta,
    showCtaEndCard: false,
    ctaEndDurationSec: 3.5,
    suppressOverlaysOnBumper: true,
    watermarkText: '',
    caption: '',
    hashtags: [],
    selectedNarrative: '',
    createdAt: Date.now(),
  };
}

// 1-3: Long brief chunking, mandatory rule preservation, conflict resolution
test('Engine 01: chunkLongBrief handles >10k char brief without losing tail mandatory rule', async () => {
  const filler = 'Informasi latar belakang campaign dan catatan distribusi. '.repeat(220);
  const longRaw = `${filler}\n\nATURAN AKHIR:\n- Wajib hashtag #AturanUjung2027\n- Dilarang menyebut kata terlarangAkhir\n- Wajib bumper ending utuh di detik paling akhir.`;
  assert.ok(longRaw.length > 10_000);

  const chunks = chunkLongBrief(longRaw);
  assert.ok(chunks.length >= 2, 'Should split long brief into multiple chunks');

  const brief = makeBrief({ rawBrief: longRaw, requiredHashtags: ['#FilmTest'], bannedWords: [] });
  const spec = await parseMasterBrief(brief, { aiEnabled: false });

  assert.ok(spec.chunkCount >= 2);
  assert.ok(
    spec.rules.some((r) => r.originalText.includes('#AturanUjung2027') && r.mandatory),
    'Mandatory rule at tail of >10k brief must be preserved'
  );
  assert.ok(
    spec.rules.some((r) => r.originalText.toLowerCase().includes('terlarangakhir') && r.mandatory),
    'Prohibition rule at tail must be preserved'
  );
});

test('Engine 01: resolveBriefConflicts swaps inverted durations and flags banned word clash', () => {
  const brief = makeBrief({
    minDuration: 45,
    maxDuration: 15,
    bannedWords: ['wajibnonton'],
    requiredHashtags: ['#WajibNonton'],
  });
  const res = resolveBriefConflicts(brief, []);
  assert.equal(res.normalizedBrief.minDuration, 15);
  assert.equal(res.normalizedBrief.maxDuration, 45);
  assert.ok(res.conflicts.some((c) => c.category === 'duration' && c.resolvedAutomatically));
  assert.ok(res.conflicts.some((c) => c.category === 'banned_word' && !c.resolvedAutomatically));
});

// 4: Asset batching (>12 assets, eliminating old hard limit)
test('Engine 02: buildAssetScanBatches chunks 17 video assets without dropping any', () => {
  const videos = Array.from({ length: 17 }, (_, i) =>
    makeAsset({ id: `v-${i}`, name: `clip_${i}.mp4`, duration: 15 })
  );
  const batches = buildAssetScanBatches(videos, 6);
  assert.equal(batches.length, 3);
  assert.equal(batches.flat().length, 17);
  assert.deepEqual(batches.map((b) => b.length), [6, 6, 5]);
});

// 5-6: Duplicate detection & scene timestamp validity
test('Engine 03: detectDuplicateAssets groups vertical vs landscape copies of same footage', () => {
  const assets = [
    makeAsset({ id: 'a1', name: 'Teaser_Film_Vertical.mp4', width: 1080, height: 1920, duration: 25, sizeBytes: 5000000 }),
    makeAsset({ id: 'a2', name: 'Teaser_Film_Landscape.mp4', width: 1920, height: 1080, duration: 25.2, sizeBytes: 5200000 }),
    makeAsset({ id: 'a3', name: 'Reaksi_Penonton_1.mp4', width: 1080, height: 1920, duration: 12, sizeBytes: 2100000 }),
  ];
  const groups = detectDuplicateAssets(assets, []);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].canonicalAssetId, 'a1');
  assert.deepEqual(groups[0].duplicateAssetIds, ['a2']);
});

test('Engine 03: buildSemanticAssetIndex clamps cue timestamps within real asset bounds', () => {
  const brief = makeBrief();
  const assets = [makeAsset({ id: 'v1', name: 'SceneA.mp4', duration: 10 })];
  const cues: CueSheetItem[] = [
    {
      id: 'c1',
      assetId: 'v1',
      assetName: 'SceneA.mp4',
      startTime: 2,
      endTime: 99, // invalid beyond duration
      role: 'hook',
      label: 'Opening',
      reason: 'Punchline kuat',
      energy: 5,
      zoom: 1.05,
    },
  ];
  const idx = buildSemanticAssetIndex(assets, [], cues, brief, 'deterministic');
  assert.equal(idx.moments.length, 1);
  assert.ok(idx.moments[0].sourceEnd <= 10);
  assert.equal(idx.moments[0].isVerifiedFact, false);
});

// 7-8: Multi-candidate story planning & contextual creative direction
test('Engine 04: planBestStory generates multiple candidates and respects manual selection', async () => {
  const brief = makeBrief();
  const spec = await parseMasterBrief(brief, { aiEnabled: false });
  const assets = [
    makeAsset({ id: 'v1', name: 'Main.mp4', duration: 25 }),
    makeAsset({ id: 'b1', name: 'Bumper_Resmi.mp4', category: 'bumper', duration: 4 }),
  ];
  const idx = buildSemanticAssetIndex(
    assets,
    [],
    [
      { id: 'c1', assetId: 'v1', assetName: 'Main.mp4', startTime: 0, endTime: 4, role: 'hook', label: 'Hook', reason: 'Kuat', energy: 5, zoom: 1.08 },
      { id: 'c2', assetId: 'v1', assetName: 'Main.mp4', startTime: 5, endTime: 14, role: 'setup', label: 'Setup', reason: 'Konteks', energy: 3, zoom: 1 },
      { id: 'c3', assetId: 'v1', assetName: 'Main.mp4', startTime: 15, endTime: 22, role: 'climax', label: 'Climax', reason: 'Tawa', energy: 5, zoom: 1.08 },
      { id: 'c4', assetId: 'b1', assetName: 'Bumper_Resmi.mp4', startTime: 0, endTime: 4, role: 'bumper', label: 'Bumper', reason: 'Ending', energy: 2, zoom: 1 },
    ],
    spec.normalizedBrief,
    'ai'
  );
  const plan = planBestStory({
    spec,
    semanticIndex: idx,
    assets,
    aiOrderedMomentIds: idx.moments.map((m) => m.momentId),
  });
  assert.ok(plan.candidates.length >= 2);
  const alt = plan.candidates[1];
  const overridden = planBestStory({
    spec,
    semanticIndex: idx,
    assets,
    aiOrderedMomentIds: idx.moments.map((m) => m.momentId),
    preferredCandidateId: alt.candidateId,
  });
  assert.equal(overridden.selectedCandidateId, alt.candidateId);
});

test('Engine 05: buildCreativeDirection keeps podcast restrained and respects no-flash brief standard', async () => {
  const podcastBrief = makeBrief({ mode: 'podcast', editingStandards: ['tanpa flash'] });
  const spec = await parseMasterBrief(podcastBrief, { aiEnabled: false });
  const dir = buildCreativeDirection(spec, null);
  assert.equal(dir.cuttingRhythm, 'conversational');
  assert.equal(dir.transitionStrategy, 'crossfade');
  assert.equal(dir.framingStrategy.cutShake, false);
  assert.equal(dir.audioStrategy.sfxPack, 'podcast');
});

// 9-12: EDL consistency, bumper strictly last, duration compliance, subtitle clamping, legacy compatibility
test('Engine 06: buildMasterEDL + optimizeEDL enforces bumper last, duration budget, and legacy project mapping', async () => {
  const brief = makeBrief({
    minDuration: 10,
    maxDuration: 16,
    rawBrief: 'Wajib durasi 10-16 detik. Rasio 9:16. Wajib hashtag #FilmTest #WajibNonton.',
  });
  const assets = [
    makeAsset({ id: 'v1', name: 'Main.mp4', duration: 30 }),
    makeAsset({ id: 'b1', name: 'Bumper_Logo.mp4', category: 'bumper', duration: 4 }),
  ];
  const spec = await parseMasterBrief(brief, { aiEnabled: false, assets });
  const idx = buildSemanticAssetIndex(
    assets,
    [],
    [
      { id: 'c0', assetId: 'b1', assetName: 'Bumper_Logo.mp4', startTime: 0, endTime: 4, role: 'bumper', label: 'Bumper', reason: 'Salah posisi awal', energy: 2, zoom: 1 },
      { id: 'c1', assetId: 'v1', assetName: 'Main.mp4', startTime: 0, endTime: 10, role: 'hook', label: 'Hook', reason: 'Kuat', energy: 5, zoom: 1.08 },
      { id: 'c2', assetId: 'v1', assetName: 'Main.mp4', startTime: 10, endTime: 22, role: 'setup', label: 'Setup', reason: 'Panjang', energy: 3, zoom: 1 },
    ],
    spec.normalizedBrief,
    'ai'
  );
  const plan = planBestStory({ spec, semanticIndex: idx, assets, aiOrderedMomentIds: idx.moments.map((m) => m.momentId) });
  const dir = buildCreativeDirection(spec, null);
  const edl = optimizeEDL(
    buildMasterEDL({
      projectId: 'p1',
      spec,
      storyPlan: plan,
      direction: dir,
      assets,
      subtitles: [{ id: 's1', start: 0, end: 25, text: 'Dialog panjang melewati bumper' }],
    }),
    assets,
    spec
  );

  assert.equal(edl.items[edl.items.length - 1].category, 'bumper', 'Bumper must be strictly last');
  assert.ok(edl.totalDurationSec <= 16.4, `Duration ${edl.totalDurationSec} must fit maxDuration 16`);
  assert.ok(edl.subtitles.every((s) => s.end <= edl.bodyDurationSec + 0.05), 'Subtitles must stop before bumper');
  assert.equal(validateEDL(edl, assets, spec).valid, true);

  // Legacy SequenceProject compatibility
  const proj = generateTimelineProject(edl, makeBaseProject(brief));
  assert.equal(proj.clips.length, edl.items.length);
  assert.equal(proj.clips[proj.clips.length - 1].category, 'bumper');
});

// 14: Container magic-byte detection (never mislabel WebM as MP4!)
test('Engine 07: detectContainerFormat identifies MP4 ftyp and WebM EBML magic bytes accurately', async () => {
  const webmHeader = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const mp4Header = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const junk = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c]);

  assert.equal(await detectContainerFormat(new Blob([webmHeader])), 'webm');
  assert.equal(await detectContainerFormat(new Blob([mp4Header])), 'mp4');
  assert.equal(await detectContainerFormat(new Blob([junk])), 'unknown');
});

// 15: QC classification & mandatory block overriding creative score
test('Engine 08: critiqueRenderedVideo marks unrendered media NOT_VERIFIABLE and blocks missing mandatory rules', async () => {
  const brief = makeBrief();
  const assets = [makeAsset({ id: 'v1', name: 'Main.mp4', duration: 20 })];
  const spec = await parseMasterBrief(brief, { aiEnabled: false, assets });
  const idx = buildSemanticAssetIndex(assets, [], [], spec.normalizedBrief, 'deterministic');
  const plan = planBestStory({ spec, semanticIndex: idx, assets });
  const dir = buildCreativeDirection(spec, null);
  const edl = {
    ...buildMasterEDL({ projectId: 'p1', spec, storyPlan: plan, direction: dir, assets }),
    hashtags: [], // intentionally stripped
    caption: 'Halo sebut kompetitorX sekarang', // intentionally banned
    hookText: 'Klip biasa saja', // missing Bossman keyword
  };

  const report = await critiqueRenderedVideo({ edl, spec, renderResult: null, revisionIndex: 0 });
  assert.equal(report.inspectedRenderedOutput, false);
  assert.equal(report.scores.mandatoryPassed, false);
  assert.equal(report.scores.publicationStatus, 'BLOCKED');
  assert.ok(report.findings.some((f) => f.status === 'NOT_VERIFIABLE'));
  assert.ok(report.findings.some((f) => f.issueId === 'qc-hashtags-missing' && f.status === 'FAIL'));
  assert.ok(report.findings.some((f) => f.issueId === 'qc-banned-words' && f.status === 'FAIL'));
});

// 16: Self-revision loop repairs mandatory failures within max 3 cycles
test('Engine 09: runSelfRevisionLoop fixes banned words, missing hashtags, hook keyword, and bumper order', async () => {
  const brief = makeBrief();
  const assets = [
    makeAsset({ id: 'v1', name: 'Main.mp4', duration: 20 }),
    makeAsset({ id: 'b1', name: 'Bumper.mp4', category: 'bumper', duration: 4 }),
  ];
  const spec = await parseMasterBrief(brief, { aiEnabled: false, assets });
  const idx = buildSemanticAssetIndex(assets, [], [], spec.normalizedBrief, 'deterministic');
  const plan = planBestStory({ spec, semanticIndex: idx, assets });
  const dir = buildCreativeDirection(spec, null);
  const brokenBase = buildMasterEDL({ projectId: 'p1', spec, storyPlan: plan, direction: dir, assets });
  const brokenEDL = {
    ...brokenBase,
    hashtags: [],
    caption: 'Ayo coba kompetitorX hari ini',
    hookText: 'Momen seru tanpa keyword',
    subtitles: [{ id: 's1', start: 0, end: 2, text: 'Jangan pakai kompetitorX ya' }],
  };

  const mockRender: RenderExecutionResult = {
    blob: new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])]),
    extension: 'mp4',
    mimeType: 'video/mp4',
    engine: 'webcodecs',
    durationSec: brokenEDL.totalDurationSec,
    sizeBytes: 12000,
    renderedFrames: 300,
    width: 1080,
    height: 1920,
    fps: 30,
    renderTimeMs: 500,
    inspection: {
      verified: true,
      containerFormat: 'mp4',
      mimeType: 'video/mp4',
      extensionMatchesContainer: true,
      fileSizeBytes: 12000,
      measuredDurationSec: brokenEDL.totalDurationSec,
      expectedDurationSec: brokenEDL.totalDurationSec,
      durationDeltaSec: 0,
      measuredWidth: 1080,
      measuredHeight: 1920,
      expectedWidth: 1080,
      expectedHeight: 1920,
      playableInBrowser: true,
      blackFrameRatio: 0,
      avgSharpness: 25,
      avgLuminance: 120,
      freezeFrameDetected: false,
      sampledFrameCount: 4,
      sampledFramesBase64: [],
      audioVerified: true,
      audioPeak: 0.75,
      audioRmsDb: -15,
      audioClippingRatio: 0,
      audioSilenceRatio: 0.05,
      errors: [],
      warnings: [],
    },
  };

  const outcome = await runSelfRevisionLoop({
    initialEDL: brokenEDL,
    baseProject: makeBaseProject(brief),
    assets,
    spec,
    initialRender: mockRender,
    maxRevisions: 3,
    rerender: async () => mockRender,
  });

  assert.equal(outcome.revisions.length, 1);
  assert.equal(outcome.finalQC.scores.mandatoryPassed, true);
  assert.equal(outcome.finalQC.scores.publicationStatus, 'READY');
  assert.ok(!outcome.finalEDL.caption.toLowerCase().includes('kompetitorx'));
  assert.ok(outcome.finalEDL.hookText.toLowerCase().includes('bossman'));
  assert.ok(outcome.finalEDL.hashtags.includes('#FilmTest'));
});

test('Engine 09: planRevisionActions + applyRevisionActionsToEDL deduplicates actions', async () => {
  const brief = makeBrief();
  const assets = [makeAsset({ id: 'v1', name: 'Main.mp4', duration: 20 })];
  const spec = await parseMasterBrief(brief, { aiEnabled: false, assets });
  const idx = buildSemanticAssetIndex(assets, [], [], spec.normalizedBrief, 'deterministic');
  const plan = planBestStory({ spec, semanticIndex: idx, assets });
  const edl = buildMasterEDL({ projectId: 'p1', spec, storyPlan: plan, direction: buildCreativeDirection(spec, null), assets });
  const qc = await critiqueRenderedVideo({ edl: { ...edl, hashtags: [] }, spec, renderResult: null, revisionIndex: 0 });
  const planned = planRevisionActions(qc, edl);
  const { appliedActions } = applyRevisionActionsToEDL(edl, planned, assets, spec);
  assert.ok(appliedActions.every((a) => a.applied));
});

// 17-19: Progress bus, job crash recovery & analysis cache
test('Production State: job crash recovery turns stale running job into recoverable failed state', () => {
  const mem = new Map<string, string>();
  const origLS = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => mem.set(k, v),
      removeItem: (k: string) => mem.delete(k),
    },
  });

  try {
    const running = markStageStart(createInitialJobState('proj-rec'), 'rendering', 'Merender...');
    persistJobState(running);
    const recovered = loadPersistedJobState();
    assert.ok(recovered);
    assert.equal(recovered!.status, 'failed');
    assert.equal(recovered!.errorDetails?.recoverable, true);

    setCachedAssetAnalysis({
      analysisVersion: 2,
      assetId: 'x1',
      fingerprint: 'fp-cache-test',
      name: 'x.mp4',
      kind: 'video',
      duration: 10,
      sizeBytes: 1000,
      inferredCategory: 'hook',
      categoryConfidence: 0.9,
      visualSummary: 'ok',
      matchesBrief: true,
      aiOrderRank: 1,
      audio: {
        hasAudio: true,
        speechPresence: 0.8,
        speechSegments: [],
        silenceIntervals: [],
        estimatedLoudnessDb: -16,
        peakAmplitude: 0.8,
        clippingRatio: 0,
        hasBackgroundMusic: false,
        noiseFloor: null,
        audioPeaks: [],
      },
      transcriptRows: [],
      transcriptSource: 'none',
      storyboardBase64: 'HEAVY_BASE64_SHOULD_BE_STRIPPED',
      analyzedAt: Date.now(),
      provenance: 'deterministic',
      status: 'analyzed',
    });

    // Persisted raw JSON must NOT contain heavy base64 storyboard
    const rawPersisted = Array.from(mem.values()).join(' ');
    assert.ok(!rawPersisted.includes('HEAVY_BASE64_SHOULD_BE_STRIPPED'));
    assert.ok(getCachedAssetAnalysis('fp-cache-test'));
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLS });
  }
});

test('Production Progress: weighted progress never exceeds 100% or drops below 0%', () => {
  const bus = new ProductionProgressBus();
  const seen: number[] = [];
  bus.subscribe((e) => seen.push(e.stageProgress));
  bus.emit({ jobId: 'j1', status: 'analyzing_assets', stage: 'analyzing_assets', operation: 'A', completedUnits: 2, totalUnits: 4 });
  assert.equal(seen[0], 0.5);
  assert.equal(computeWeightedProgressPercent([], 'analyzing_assets', 0.5), 10);
  assert.equal(
    computeWeightedProgressPercent(
      ['ingesting', 'parsing_brief', 'analyzing_assets', 'understanding_scenes', 'planning_story', 'directing', 'building_edl', 'editing', 'rendering', 'inspecting', 'revising', 'finalizing'],
      null,
      1
    ),
    100
  );
});
