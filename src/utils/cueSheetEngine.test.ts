import assert from 'node:assert/strict';
import test from 'node:test';
import type { CampaignBrief, MediaAsset } from '../types/clip';
import {
  buildFallbackHighlightCueSheet,
  cueSheetToTimelineClips,
  deduplicateVariantAssets,
  enforceCueSheetBudget,
  enforceSceneContinuity,
  formatCueStamp,
  getIdealViralTargetDuration,
  resolveSafeFitMode,
  sanitizeAiCueSheet,
  snapCueSheetToTranscriptBoundaries,
} from './cueSheetEngine';

const BASE_BRIEF: CampaignBrief = {
  id: 'b-test',
  title: 'Test Film Campaign',
  version: '1.0',
  createdDate: '2026-01-14',
  mode: 'film',
  platform: 'TikTok & Reels',
  defaultCaptionStyle: 'bold-pop',
  objective: 'Highlight momen terbaik film + reaksi penonton.',
  rawBrief: '',
  aspectRatio: '9:16',
  minDuration: 10,
  maxDuration: 120,
  maxHookPercent: 40,
  allowedPlatforms: ['TikTok', 'Reels'],
  requiredHashtags: ['#FilmTest'],
  requiredCta: 'Saksikan di bioskop',
  optionalScreenLabel: 'Film Test · 14 Januari 2026',
  bannedWords: [],
  castList: [],
  narratives: [],
  recommendedHooks: [],
  requireReactionFootage: true,
  requireMixingAsset: false,
  requireBumperEnding: true,
  bumperLabel: 'Ending',
  materialSlots: [],
  isCustom: false,
};

function makeAsset(overrides: Partial<MediaAsset>): MediaAsset {
  return {
    id: overrides.id ?? 'a1',
    name: overrides.name ?? 'clip.mp4',
    category: overrides.category ?? 'trailer',
    kind: 'video',
    objectUrl: 'blob:test',
    file: new File([''], overrides.name ?? 'clip.mp4', { type: 'video/mp4' }),
    duration: overrides.duration ?? 30,
    sizeBytes: 1000,
    width: overrides.width ?? 1080,
    height: overrides.height ?? 1920,
    createdAt: 0,
    ...overrides,
  };
}

test('getIdealViralTargetDuration caps 120s briefs to viral 36-48s sweet spot', () => {
  assert.equal(getIdealViralTargetDuration({ ...BASE_BRIEF, maxDuration: 120 }), 36);
  assert.equal(getIdealViralTargetDuration({ ...BASE_BRIEF, minDuration: 10, maxDuration: 30 }), 30);
  assert.equal(getIdealViralTargetDuration({ ...BASE_BRIEF, minDuration: 50, maxDuration: 90 }), 50);
});

test('formatCueStamp formats minutes and tenths cleanly', () => {
  assert.equal(formatCueStamp(0), '00:00.0');
  assert.equal(formatCueStamp(3.24), '00:03.2');
  assert.equal(formatCueStamp(74.6), '01:14.6');
});

test('buildFallbackHighlightCueSheet cuts tight highlights instead of dumping 2+ minutes of raw footage', () => {
  const assets = [
    makeAsset({ id: 'hero1', name: 'HERO_LEYA.mp4', duration: 53, category: 'trailer' }),
    makeAsset({ id: 'hero2', name: 'HERO_VINO.mp4', duration: 70, category: 'trailer' }),
    makeAsset({ id: 'reaksi', name: 'REAKSI_MARSHA.mp4', duration: 33, category: 'reaksi' }),
    makeAsset({ id: 'bumper', name: 'WAJIB_ENDING.mp4', duration: 9, category: 'bumper' }),
  ];

  const cues = buildFallbackHighlightCueSheet(assets, BASE_BRIEF);
  assert.ok(cues.length >= 4, 'Expected multi-cut highlight cue sheet');
  assert.equal(cues[0].role, 'hook', 'First cut must be cold-open hook');
  assert.ok(cues[0].endTime - cues[0].startTime <= 4.0, 'Hook cut must stay tight');
  assert.equal(cues[cues.length - 1].role, 'bumper', 'Ending bumper must be strictly last');
  assert.equal(cues[cues.length - 1].endTime - cues[cues.length - 1].startTime, 9, 'Bumper duration kept intact');

  const totalDur = cues.reduce((s, c) => s + (c.endTime - c.startTime), 0);
  const rawDur = assets.reduce((s, a) => s + a.duration, 0);
  assert.ok(totalDur < rawDur * 0.45, `Expected tight highlight (${totalDur}s) << raw (${rawDur}s)`);
  assert.ok(totalDur <= BASE_BRIEF.maxDuration, 'Must never exceed brief.maxDuration');
});

test('sanitizeAiCueSheet clamps timestamps, caps >14s body cuts, guarantees bumper last, and enforces maxDuration', () => {
  const assets = [
    makeAsset({ id: 'v1', name: 'SceneA.mp4', duration: 40, category: 'trailer' }),
    makeAsset({ id: 'v2', name: 'ReaksiB.mp4', duration: 25, category: 'reaksi' }),
    makeAsset({ id: 'b1', name: 'Ending.mp4', duration: 8, category: 'bumper' }),
  ];
  const shortBrief = { ...BASE_BRIEF, maxDuration: 22 };

  const sanitized = sanitizeAiCueSheet(
    [
      { assetId: 'v1', startTime: -5, endTime: 99, role: 'hook', label: 'Konflik', reason: 'Panas', energy: 9, zoom: 1.9 },
      { assetId: 'v2', startTime: 5, endTime: 24, role: 'reaction', label: 'Reaksi', reason: 'Nangis', energy: 4, zoom: 1.08 },
      { assetId: 'unknown', startTime: 0, endTime: 5, role: 'setup', label: 'Invalid', reason: 'Skip', energy: 2 },
    ],
    assets,
    shortBrief
  );

  assert.equal(sanitized.length, 3, 'Should drop invalid asset and auto-append required bumper');
  assert.equal(sanitized[0].startTime, 0, 'Negative startTime clamped to 0');
  assert.ok(sanitized[0].zoom <= 1.18, 'Excessive zoom clamped safely');
  assert.equal(sanitized[sanitized.length - 1].role, 'bumper', 'Required bumper must be last');
  const total = sanitized.reduce((acc, c) => acc + (c.endTime - c.startTime), 0);
  assert.ok(total <= shortBrief.maxDuration + 0.05, `Total ${total}s must obey maxDuration ${shortBrief.maxDuration}s`);
});

test('sanitizeAiCueSheet falls back gracefully on empty or invalid AI array', () => {
  const assets = [makeAsset({ id: 'v1', name: 'Solo.mp4', duration: 60, category: 'trailer' })];
  const fallback = sanitizeAiCueSheet([], assets, BASE_BRIEF);
  assert.ok(fallback.length >= 2);
  assert.equal(fallback[0].role, 'hook');
});

test('enforceCueSheetBudget preserves bumper length when trimming long body cuts', () => {
  const tightBrief = { ...BASE_BRIEF, maxDuration: 15 };
  const trimmed = enforceCueSheetBudget(
    [
      { id: 'c1', assetId: 'v1', assetName: 'a.mp4', startTime: 0, endTime: 10, role: 'hook', label: 'H', reason: '', energy: 5, zoom: 1.1 },
      { id: 'c2', assetId: 'v2', assetName: 'b.mp4', startTime: 0, endTime: 12, role: 'setup', label: 'S', reason: '', energy: 3, zoom: 1 },
      { id: 'cb', assetId: 'b1', assetName: 'end.mp4', startTime: 0, endTime: 6, role: 'bumper', label: 'E', reason: '', energy: 2, zoom: 1 },
    ],
    tightBrief
  );
  assert.equal(trimmed[2].role, 'bumper');
  assert.equal(trimmed[2].endTime - trimmed[2].startTime, 6);
  const sum = trimmed.reduce((a, c) => a + (c.endTime - c.startTime), 0);
  assert.ok(sum <= 15.1);
});

test('cueSheetToTimelineClips sets fit-blur for landscape clips and keeps bumper at zoom 1', () => {
  const assets = [
    makeAsset({ id: 'land', name: 'Movie16x9.mp4', width: 1920, height: 1080, duration: 40, category: 'trailer' }),
    makeAsset({ id: 'bump', name: 'End.mp4', width: 1080, height: 1920, duration: 8, category: 'bumper' }),
  ];
  const clips = cueSheetToTimelineClips(
    [
      { id: '1', assetId: 'land', assetName: 'Movie16x9.mp4', startTime: 12, endTime: 15.5, role: 'hook', label: 'Momen Emosi', reason: 'Close up', energy: 5, zoom: 1.14 },
      { id: '2', assetId: 'bump', assetName: 'End.mp4', startTime: 0, endTime: 8, role: 'bumper', label: 'Ending', reason: 'Wajib', energy: 2, zoom: 1.1 },
    ],
    assets,
    1.1
  );

  assert.equal(clips[0].fitMode, 'fit-blur');
  assert.equal(clips[0].zoom, 1.14);
  assert.equal(clips[0].cueRole, 'hook');
  assert.equal(clips[0].cueReason, 'Close up');
  assert.equal(clips[1].fitMode, 'fill');
  assert.equal(clips[1].zoom, 1);
  assert.equal(clips[1].category, 'bumper');
});

test('resolveSafeFitMode uses fit-blur for 4:5, 1:1, and 16:9 bumpers to prevent text cropping', () => {
  assert.equal(resolveSafeFitMode(makeAsset({ width: 1080, height: 1920, category: 'bumper' }), true), 'fill');
  assert.equal(resolveSafeFitMode(makeAsset({ width: 1080, height: 1350, category: 'bumper' }), true), 'fit-blur');
  assert.equal(resolveSafeFitMode(makeAsset({ width: 1080, height: 1080, category: 'bumper' }), true), 'fit-blur');
  assert.equal(resolveSafeFitMode(makeAsset({ width: 1920, height: 1080, category: 'bumper' }), true), 'fit-blur');
  assert.equal(resolveSafeFitMode(makeAsset({ width: undefined, height: undefined, category: 'bumper' }), true), 'fit-blur');
  assert.equal(resolveSafeFitMode(makeAsset({ width: 1080, height: 1350, category: 'trailer' }), false), 'fill');
});

test('buildFallbackHighlightCueSheet starts sequentially at 0 and excludes bumper-named clips from body cuts', () => {
  const assets = [
    makeAsset({ id: 'k1', name: 'Klip1_Bossman.mp4', duration: 25, category: 'trailer' }),
    makeAsset({ id: 'ob', name: 'OFFICIAL_BUMPER_MSB3.mp4', duration: 8, category: 'trailer' }),
  ];
  const cues = buildFallbackHighlightCueSheet(assets, BASE_BRIEF);
  assert.equal(cues[0].assetId, 'k1');
  assert.equal(cues[0].startTime, 0);
  assert.equal(cues[cues.length - 1].assetId, 'ob');
  assert.equal(cues[cues.length - 1].role, 'bumper');
  assert.equal(cues.filter((c) => c.assetId === 'ob').length, 1);
});

test('deduplicateVariantAssets drops duplicate landscape teaser and favors vertical/numbered story clips', () => {
  const assets = [
    makeAsset({ id: 't-land', name: 'TEASER MSB 3_SOSMED.mp4', width: 1920, height: 1080, duration: 21 }),
    makeAsset({ id: 't-vert', name: 'TEASER MSB 3_VERTICAL.mp4', width: 1080, height: 1350, duration: 21 }),
    makeAsset({ id: 'k1', name: '1. KLIP MSB.mp4', width: 1920, height: 1080, duration: 25 }),
  ];
  const deduped = deduplicateVariantAssets(assets);
  assert.equal(deduped.length, 2);
  assert.ok(deduped.some((a) => a.id === 't-vert'));
  assert.ok(!deduped.some((a) => a.id === 't-land'));

  const cues = buildFallbackHighlightCueSheet(assets, BASE_BRIEF);
  assert.equal(cues[0].assetId, 'k1', 'Story clip 1. KLIP MSB should be prioritized over teaser');
  assert.equal(cues.some((c) => c.assetId === 't-land'), false);
});

test('sanitizeAiCueSheet drops heavily overlapping repeated cuts and snapCueSheetToTranscriptBoundaries aligns to sentences', () => {
  const assets = [makeAsset({ id: 'k1', name: '1. KLIP MSB.mp4', duration: 25 })];
  const sanitized = sanitizeAiCueSheet(
    [
      { assetId: 'k1', startTime: 2.4, endTime: 7.2, role: 'hook', label: 'Panggil', reason: 'Awal', energy: 5 },
      { assetId: 'k1', startTime: 3.0, endTime: 7.0, role: 'setup', label: 'Dup', reason: 'Ulang', energy: 3 },
      { assetId: 'k1', startTime: 10.6, endTime: 16.5, role: 'climax', label: 'Puncak', reason: 'Lucu', energy: 5 },
    ],
    assets,
    BASE_BRIEF
  );
  assert.equal(sanitized.length, 2, 'Duplicate overlapping cut should be dropped');

  const transcriptMap = new Map([
    [
      'k1',
      [
        { start: 2.0, end: 6.8, text: 'Kerani masuk sini sekarang!' },
        { start: 10.0, end: 17.2, text: 'Ini makan malam spesial dari Mami.' },
      ],
    ],
  ]);
  const snapped = snapCueSheetToTranscriptBoundaries(sanitized, transcriptMap, assets, BASE_BRIEF);
  assert.equal(snapped[0].startTime, 1.8);
  assert.equal(snapped[0].endTime, 7.1);
  assert.equal(snapped[1].startTime, 9.8);
  assert.equal(snapped[1].endTime, 17.5);
});

test('enforceSceneContinuity removes zigzag A->B->A jumps while keeping bumper strictly last', () => {
  const ordered = enforceSceneContinuity([
    { id: '1', assetId: 'dinner', assetName: 'Dinner.mp4', startTime: 2, endTime: 6, role: 'hook', label: 'H', reason: '', energy: 5, zoom: 1 },
    { id: '2', assetId: 'office', assetName: 'Office.mp4', startTime: 1, endTime: 5, role: 'setup', label: 'O', reason: '', energy: 3, zoom: 1 },
    { id: '3', assetId: 'dinner', assetName: 'Dinner.mp4', startTime: 9, endTime: 14, role: 'reaction', label: 'R', reason: '', energy: 4, zoom: 1 },
    { id: '4', assetId: 'bumper', assetName: 'Bumper.mp4', startTime: 0, endTime: 8, role: 'bumper', label: 'B', reason: '', energy: 2, zoom: 1 },
  ]);
  assert.deepEqual(
    ordered.map((c) => c.id),
    ['1', '3', '2', '4']
  );
  assert.equal(ordered[0].role, 'hook');
  assert.equal(ordered[3].role, 'bumper');
});

test('sanitizeAiCueSheet prunes tiny <1.8s orphan body slivers only when story is already rich (>=3 cuts, >=12s)', () => {
  const assets = [
    makeAsset({ id: 'a1', name: 'Teaser.mp4', duration: 20 }),
    makeAsset({ id: 'a2', name: 'MainScene.mp4', duration: 30 }),
    makeAsset({ id: 'b1', name: 'Bumper.mp4', duration: 6, category: 'bumper' }),
  ];
  const pruned = sanitizeAiCueSheet(
    [
      { assetId: 'a1', startTime: 0, endTime: 1.4, role: 'hook', label: 'Orphan', reason: 'Tiny', energy: 4 },
      { assetId: 'a2', startTime: 1, endTime: 7, role: 'setup', label: 'Setup', reason: 'Utuh', energy: 4 },
      { assetId: 'a2', startTime: 8, endTime: 16, role: 'climax', label: 'Climax', reason: 'Puncak', energy: 5 },
      { assetId: 'b1', startTime: 0, endTime: 6, role: 'bumper', label: 'Ending', reason: 'Wajib', energy: 2 },
    ],
    assets,
    BASE_BRIEF
  );
  assert.deepEqual(
    pruned.map((c) => c.label),
    ['Setup', 'Climax', 'Ending']
  );

  // When total body < 12s or fewer than 3 cuts, short cuts are preserved safely (plus auto-appended bumper)
  const shortKept = sanitizeAiCueSheet(
    [
      { assetId: 'a1', startTime: 0, endTime: 1.4, role: 'hook', label: 'ShortHook', reason: '', energy: 4 },
      { assetId: 'a2', startTime: 1, endTime: 6, role: 'setup', label: 'Main', reason: '', energy: 3 },
    ],
    assets,
    BASE_BRIEF
  );
  assert.deepEqual(
    shortKept.map((c) => c.label),
    ['ShortHook', 'Main', 'Ending / Bumper']
  );
});

test('snapCueSheetToTranscriptBoundaries extends mid-sentence end cuts to finish the active spoken line', () => {
  const assets = [makeAsset({ id: 'k1', name: 'Scene.mp4', duration: 30 })];
  const transcriptMap = new Map([
    [
      'k1',
      [
        { start: 0.5, end: 3.2, text: 'Kalau ada satu hal yang penting' },
        { start: 3.5, end: 7.4, text: 'ya rasanya benar benar bikin kaget banget!' },
      ],
    ],
  ]);
  const snapped = snapCueSheetToTranscriptBoundaries(
    [
      { id: 'c1', assetId: 'k1', assetName: 'Scene.mp4', startTime: 0.5, endTime: 6.1, role: 'hook', label: 'H', reason: '', energy: 5, zoom: 1 },
    ],
    transcriptMap,
    assets,
    BASE_BRIEF
  );
  // Must extend past 6.1 -> 7.4 + 0.28 pad = 7.68 -> 7.7 (rounded to 0.1) instead of chopping back to 3.2!
  assert.equal(snapped[0].endTime, 7.7);
});

test('enforceCueSheetBudget trims lower-priority setup cuts before shortening hook or climax punchlines', () => {
  const budgetBrief = { ...BASE_BRIEF, maxDuration: 18 };
  const trimmed = enforceCueSheetBudget(
    [
      { id: 'c1', assetId: 'v1', assetName: 'a.mp4', startTime: 10, endTime: 14, role: 'hook', label: 'H', reason: '', energy: 5, zoom: 1.1 },
      { id: 'c2', assetId: 'v1', assetName: 'a.mp4', startTime: 0, endTime: 9, role: 'setup', label: 'S', reason: '', energy: 2, zoom: 1 },
      { id: 'c3', assetId: 'v2', assetName: 'b.mp4', startTime: 5, endTime: 10, role: 'climax', label: 'C', reason: '', energy: 5, zoom: 1.08 },
      { id: 'cb', assetId: 'b1', assetName: 'end.mp4', startTime: 0, endTime: 5, role: 'bumper', label: 'E', reason: '', energy: 2, zoom: 1 },
    ],
    budgetBrief
  );
  const hook = trimmed.find((c) => c.id === 'c1')!;
  const setup = trimmed.find((c) => c.id === 'c2')!;
  const climax = trimmed.find((c) => c.id === 'c3')!;
  const bumper = trimmed.find((c) => c.id === 'cb')!;
  assert.equal(hook.endTime - hook.startTime, 4, 'Hook punchline should remain intact');
  assert.equal(climax.endTime - climax.startTime, 5, 'Climax punchline should remain intact');
  assert.ok(setup.endTime - setup.startTime < 4, 'Setup clip should absorb the trim first');
  assert.equal(bumper.endTime - bumper.startTime, 5, 'Bumper duration must stay intact');
});

test('sanitizeAiCueSheet keeps an intentional flash-forward cold-open hook at slot 0', () => {
  const assets = [
    makeAsset({ id: 'a1', name: 'Dinner.mp4', duration: 30 }),
    makeAsset({ id: 'a2', name: 'Office.mp4', duration: 20 }),
    makeAsset({ id: 'b1', name: 'Bumper.mp4', duration: 6, category: 'bumper' }),
  ];
  const cues = sanitizeAiCueSheet(
    [
      { assetId: 'a1', startTime: 18, endTime: 22, role: 'hook', label: 'ColdOpenPeak', reason: 'Peak', energy: 5 },
      { assetId: 'a2', startTime: 0, endTime: 5, role: 'setup', label: 'OfficeSetup', reason: 'Setup', energy: 3 },
      { assetId: 'a1', startTime: 2, endTime: 9, role: 'setup', label: 'DinnerBuild', reason: 'Build', energy: 3 },
      { assetId: 'b1', startTime: 0, endTime: 6, role: 'bumper', label: 'Ending', reason: 'Wajib', energy: 2 },
    ],
    assets,
    BASE_BRIEF
  );
  assert.equal(cues[0].label, 'ColdOpenPeak', 'Flash-forward hook must stay at slot 0');
  assert.equal(cues[cues.length - 1].role, 'bumper', 'Bumper must stay strictly last');
});
