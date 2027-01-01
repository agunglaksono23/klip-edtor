import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLoudnessMakeupGain, splitClipBySpeechIntervals } from './audioTools';
import {
  remapSubtitlesForSilenceCut,
  resolveClipFocusAndZoomAtProgress,
} from './briefEngine';
import { generateBatchVariations } from './batchGenerator';
import { buildBatchCaptionPackText, buildCaptionPackText, slugifyFilename } from './exportExtras';
import { INITIAL_BRIEFS } from '../data/seedData';
import type { MediaAsset, SequenceProject, TimelineClip } from '../types/clip';

const BASE_CLIP: TimelineClip = {
  id: 'c1',
  assetId: 'a1',
  title: 'Podcast Main',
  category: 'trailer',
  startTime: 0,
  endTime: 12,
  fitMode: 'fill',
  focusX: 0.2,
  focusY: 0.4,
  focusEndX: 0.8,
  focusEndY: 0.5,
  zoom: 1,
  kenBurnsZoom: 0.1,
  speed: 1,
  volume: 1,
};

const BASE_PROJECT: SequenceProject = {
  id: 'p1',
  title: 'Tips Konten Viral!',
  briefId: INITIAL_BRIEFS[0].id,
  aspectRatio: '9:16',
  clips: [BASE_CLIP],
  bgmAssetId: null,
  bgmVolume: 0.25,
  bgmStartOffset: 0,
  subtitles: [{ id: 's1', start: 0, end: 2.5, text: 'Ini rahasianya' }],
  captionStyle: 'bold-pop',
  subtitlePositionY: 0.66,
  hookText: 'Jangan skip 3 detik pertama',
  hookStyle: 'glass',
  showHookBanner: true,
  hookDurationSec: 3.5,
  persistentLabel: '',
  showPersistentLabel: false,
  ctaBannerText: 'Follow untuk tips lain',
  showCtaEndCard: false,
  ctaEndDurationSec: 3,
  suppressOverlaysOnBumper: true,
  watermarkText: '',
  caption: 'Simpan video ini sekarang',
  hashtags: ['#tips', '#kreator'],
  selectedNarrative: '',
  createdAt: 1000,
};

test('resolveClipFocusAndZoomAtProgress interpolates focus pan and Ken Burns zoom smoothly', () => {
  const start = resolveClipFocusAndZoomAtProgress(BASE_CLIP, 0);
  const mid = resolveClipFocusAndZoomAtProgress(BASE_CLIP, 0.5);
  const end = resolveClipFocusAndZoomAtProgress(BASE_CLIP, 1);

  assert.equal(start.focusX, 0.2);
  assert.equal(start.zoom, 1);
  assert.ok(Math.abs(mid.focusX - 0.5) < 0.001);
  assert.ok(Math.abs(mid.zoom - 1.05) < 0.001);
  assert.equal(end.focusX, 0.8);
  assert.ok(Math.abs(end.zoom - 1.1) < 0.001);
});

test('computeLoudnessMakeupGain boosts quiet speech and attenuates hot audio safely', () => {
  // Quiet audio around -30 dBFS (~0.0316 RMS) -> boosted, capped at maxBoostGain
  const quietGain = computeLoudnessMakeupGain([0.03, 0.032, 0.031], -14);
  assert.ok(quietGain > 1.5 && quietGain <= 2.4);

  // Loud audio around -6 dBFS (~0.5 RMS) -> reduced below 1.0
  const loudGain = computeLoudnessMakeupGain([0.5, 0.48, 0.52], -14);
  assert.ok(loudGain < 0.7 && loudGain >= 0.45);

  // Pure silence -> safe unity gain
  assert.equal(computeLoudnessMakeupGain([0, 0.001], -14), 1);
});

test('generateBatchVariations creates distinct brief-compliant A/B variants', () => {
  const variants = generateBatchVariations(BASE_PROJECT, [], INITIAL_BRIEFS[0], 4);
  assert.equal(variants.length, 4);
  const ids = new Set(variants.map((v) => v.id));
  assert.equal(ids.size, 4);
  const presets = new Set(variants.map((v) => v.viralStylePreset));
  assert.ok(presets.size >= 3);
  variants.forEach((v) => {
    assert.ok(v.hookText.length > 0);
    assert.equal(v.showHookBanner, true);
    assert.equal(v.clips.length, 1);
    assert.equal(v.subtitles.length, 1);
  });
});

test('generateBatchVariations clears stale subtitles and cueSheet when clip windows shift', () => {
  const longAsset: MediaAsset = {
    id: 'a1',
    name: 'LongPodcast.mp4',
    category: 'trailer',
    kind: 'video',
    objectUrl: 'blob:test-long',
    file: {} as File,
    duration: 120,
    sizeBytes: 1000,
    createdAt: 0,
  };
  const projectWithCue: SequenceProject = {
    ...BASE_PROJECT,
    cueSheet: [
      {
        id: 'cue-1',
        assetId: 'a1',
        assetName: 'LongPodcast.mp4',
        startTime: 0,
        endTime: 12,
        role: 'hook',
        label: 'Opening',
        reason: 'Hook',
        energy: 5,
        zoom: 1.1,
      },
    ],
  };
  const variants = generateBatchVariations(projectWithCue, [longAsset], INITIAL_BRIEFS[0], 3);
  // Variant 0 keeps the original window -> keeps subtitles & cueSheet
  assert.equal(variants[0].clips[0].startTime, 0);
  assert.equal(variants[0].subtitles.length, 1);
  assert.equal(variants[0].cueSheet?.length, 1);

  // Later variants shift to a different window -> clears stale subtitles & cueSheet
  assert.ok(variants[1].clips[0].startTime > 0);
  assert.equal(variants[1].subtitles.length, 0);
  assert.equal(variants[1].cueSheet, undefined);
});

test('remapSubtitlesForSilenceCut preserves and shifts subtitles on clips with non-zero startTime', () => {
  const offsetClip: TimelineClip = {
    ...BASE_CLIP,
    startTime: 10,
    endTime: 22, // 12s clip starting at 10s in source video
  };
  // Relative speech intervals inside [10..22]: [0..4] and [6..10] (dead air [4..6] and [10..12] cut)
  const relIntervals = [
    { start: 0, end: 4 },
    { start: 6, end: 10 },
  ];
  const split = splitClipBySpeechIntervals(offsetClip, relIntervals);
  assert.equal(split.length, 2);
  assert.equal(split[0].startTime, 10);
  assert.equal(split[0].endTime, 14);
  assert.equal(split[1].startTime, 16);
  assert.equal(split[1].endTime, 20);

  const remapped = remapSubtitlesForSilenceCut(
    [
      { id: 's1', start: 0.5, end: 2.5, text: 'Kalimat pertama' },
      { id: 's2', start: 6.5, end: 8.5, text: 'Kalimat kedua' },
    ],
    [
      {
        assetId: offsetClip.assetId,
        oldStart: offsetClip.startTime,
        oldEnd: offsetClip.endTime,
        speed: 1,
        seqStart: 0,
        seqEnd: 12,
        keptIntervals: split.map((s) => ({ start: s.startTime, end: s.endTime })),
      },
    ]
  );

  assert.equal(remapped.length, 2);
  assert.equal(remapped[0].start, 0.5);
  assert.equal(remapped[0].end, 2.5);
  // 2s dead air removed before second speech segment -> shifts from 6.5..8.5 to 4.5..6.5
  assert.equal(remapped[1].start, 4.5);
  assert.equal(remapped[1].end, 6.5);
});

test('exportExtras generates readable caption packs preserving blank lines and clean slugs', () => {
  assert.equal(slugifyFilename('Tips Konten Viral! (2027)'), 'tips-konten-viral-2027');
  const txt = buildCaptionPackText(BASE_PROJECT, INITIAL_BRIEFS[0]);
  assert.ok(txt.includes('Tips Konten Viral!'));
  assert.ok(txt.includes('#tips #kreator'));
  assert.ok(txt.includes('\n\n--- CAPTION SIAP POSTING ---'));
  assert.ok(txt.includes('\n\n--- HASHTAG ---'));
  assert.ok(txt.includes('\n\n--- PLATFORM ---'));
  const batchTxt = buildBatchCaptionPackText(
    [BASE_PROJECT, { ...BASE_PROJECT, id: 'p2', title: 'Varian 2' }],
    INITIAL_BRIEFS
  );
  assert.ok(batchTxt.includes('[#1]'));
  assert.ok(batchTxt.includes('[#2]'));
});
