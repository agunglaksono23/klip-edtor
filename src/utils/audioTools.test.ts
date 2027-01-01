import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeActiveSpeechIntervals,
  formatTranscriptHintFromSubtitles,
  offsetSubtitleSegments,
  sliceAndOffsetSubtitles,
  splitClipBySpeechIntervals,
} from './audioTools';
import type { TimelineClip } from '../types/clip';

test('computeActiveSpeechIntervals trims long silence and preserves padded speech', () => {
  // 50ms per frame:
  // 0.00 - 0.80s speech (16 frames)
  // 0.80 - 1.80s silence (20 frames = 1.0s)
  // 1.80 - 2.60s speech (16 frames)
  const rms = [
    ...Array(16).fill(0.25),
    ...Array(20).fill(0.002),
    ...Array(16).fill(0.22),
  ];
  const intervals = computeActiveSpeechIntervals(rms, 0.05, {
    minSilenceSec: 0.45,
    minSpeechSec: 0.35,
    padSec: 0.05,
  });
  assert.equal(intervals.length, 2);
  assert.ok(intervals[0].start <= 0.05);
  assert.ok(intervals[0].end >= 0.8 && intervals[0].end <= 0.9);
  assert.ok(intervals[1].start >= 1.7 && intervals[1].start <= 1.8);
  assert.ok(intervals[1].end >= 2.55);
});

test('computeActiveSpeechIntervals ignores brief pauses under minSilenceSec', () => {
  // 0.5s speech, 0.25s pause, 0.5s speech -> stays 1 continuous interval
  const rms = [
    ...Array(10).fill(0.2),
    ...Array(5).fill(0.002),
    ...Array(10).fill(0.2),
  ];
  const intervals = computeActiveSpeechIntervals(rms, 0.05, {
    minSilenceSec: 0.45,
    minSpeechSec: 0.35,
    padSec: 0.05,
  });
  assert.equal(intervals.length, 1);
});

test('computeActiveSpeechIntervals returns empty array for pure silence', () => {
  const rms = Array(30).fill(0.0005);
  assert.deepEqual(computeActiveSpeechIntervals(rms, 0.05), []);
});

test('splitClipBySpeechIntervals creates trimmed timeline segments accurately', () => {
  const clip: TimelineClip = {
    id: 'c1',
    assetId: 'a1',
    title: 'Podcast Intro',
    category: 'trailer',
    startTime: 2,
    endTime: 10,
    fitMode: 'fill',
    focusX: 0.5,
    focusY: 0.4,
    zoom: 1,
    speed: 1,
    volume: 1,
  };
  const split = splitClipBySpeechIntervals(clip, [
    { start: 0, end: 2.5 },
    { start: 4, end: 7 },
  ]);
  assert.equal(split.length, 2);
  assert.equal(split[0].id, 'c1');
  assert.equal(split[0].startTime, 2);
  assert.equal(split[0].endTime, 4.5);
  assert.equal(split[1].startTime, 6);
  assert.equal(split[1].endTime, 9);
});

test('offsetSubtitleSegments shifts per-clip rows cleanly and clamps within clip slot', () => {
  const shifted = offsetSubtitleSegments(
    [
      { start: 0.5, end: 2.0, text: 'Kerani!' },
      { start: 3.0, end: 9.0, text: 'Melewati batas', highlightWord: 'batas' },
      { start: 4.95, end: 5.05, text: 'Terlalu pendek' },
    ],
    10,
    15,
    1
  );
  assert.equal(shifted.length, 2);
  assert.deepEqual(shifted[0], { start: 10.5, end: 12, text: 'Kerani!' });
  assert.deepEqual(shifted[1], { start: 13, end: 15, text: 'Melewati batas', highlightWord: 'batas' });
});

test('formatTranscriptHintFromSubtitles builds compact timestamped dialogue hint for AI Director', () => {
  const hint = formatTranscriptHintFromSubtitles([
    {
      assetName: '1. KLIP MSB.mp4',
      rows: [
        { start: 1.2, end: 3.0, text: 'Kerani! Sini kamu!' },
        { start: 3.5, end: 5.2, text: 'Iya Bos?' },
      ],
    },
  ]);
  assert.match(hint, /\[1\. KLIP MSB 1\.2s-3\.0s\] Kerani! Sini kamu!/);
  assert.match(hint, /\[1\. KLIP MSB 3\.5s-5\.2s\] Iya Bos\?/);
});

test('sliceAndOffsetSubtitles drops pre-cut dialogue and maps surviving rows cleanly without piling at 0', () => {
  const cached = [
    { start: 0.5, end: 3.0, text: 'Sebelum potongan' }, // completely before clipStart 5
    { start: 3.0, end: 5.5, text: 'Sebagian kecil saja' }, // only 0.5/2.5 = 20% inside (<35%) -> dropped
    { start: 5.2, end: 7.0, text: 'Dialog pas' }, // fully inside [5, 11]
    { start: 10.0, end: 12.0, text: 'Setengah keluar', highlightWord: 'keluar' }, // 1.0/2.0 = 50% inside -> trimmed cleanly
    { start: 11.5, end: 13.0, text: 'Sesudah potongan' }, // completely after clipEnd 11
  ];
  const mapped = sliceAndOffsetSubtitles(cached, 5, 11, 20, 26, 1);
  assert.equal(mapped.length, 2);
  assert.deepEqual(mapped[0], { start: 20.2, end: 22, text: 'Dialog pas' });
  assert.deepEqual(mapped[1], { start: 25, end: 26, text: 'Setengah keluar', highlightWord: 'keluar' });
});

